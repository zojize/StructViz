import type { AdapterError, AdapterEvent, StepResult } from '~/language-support/contract/adapter'
import type { StepEffects } from '~/language-support/contract/effects'
import { EVENT_LOG_LIMIT } from '~/language-support/contract/adapter'
import { diffWindowBytes } from './helpers'

export const DATA_SEG_START = 0x10000000
export const STACK_TOP = 0x80000000
const HISTORY_LIMIT = 4096

interface Instruction extends StepResult {
  registers: Int32Array
  pc: number | null
  anchorLine: number
  outputLength: number
  error: AdapterError | null
  events: AdapterEvent[]
  effects: StepEffects
}

interface WordChange {
  address: number
  before: number
  after: number
}

interface MemoryChange {
  before: { data: number, stack: number }
  after: { data: number, stack: number }
  words: WordChange[]
  firstWrites: number[]
}

interface Frame {
  instruction: Instruction
  change?: MemoryChange
}

// JsSpim's data window starts at a fixed address. Its stack ends at one.
function resize(words: Int32Array, length: number, stack: boolean) {
  if (words.length === length)
    return words
  const result = new Int32Array(length)
  const shared = Math.min(words.length, length)
  const offset = stack ? words.length - shared : 0
  result.set(words.subarray(offset, offset + shared), stack ? length - shared : 0)
  return result
}

/**
 * Keep one private display image. The singleton simulator stays at the newest
 * instruction, so navigating recorded steps never calls into it or repeats I/O.
 */
export function createInstructionHistory(initial: Instruction, data: Int32Array = new Int32Array(), stack: Int32Array = new Int32Array()) {
  const frames: Frame[] = [{ instruction: initial }]
  const written = new Set<number>()
  let firstStep = 0
  let index = 0

  // Only initialized, non-zero .data bytes are observable before execution.
  for (let i = 0; i < data.length; i++) {
    if (!data[i])
      continue
    for (let b = 0; b < 4; b++) {
      if ((data[i] >>> (b * 8)) & 0xFF)
        written.add(DATA_SEG_START + i * 4 + b)
    }
  }

  function diffMemory(nextData: Int32Array, nextStack: Int32Array, onWrite: (address: number, length: number) => void): MemoryChange {
    const words: WordChange[] = []
    const firstWrites: number[] = []
    function compare(prev: Int32Array, next: Int32Array, isStack: boolean) {
      const prevBase = isStack ? STACK_TOP - prev.byteLength : DATA_SEG_START
      const nextBase = isStack ? STACK_TOP - next.byteLength : DATA_SEG_START
      const runs = diffWindowBytes(prev, prevBase, next, nextBase, (address, before, after) => {
        words.push({ address, before, after })
      })
      // A shrinking window can hide non-zero words without writing to them.
      for (let i = 0; i < prev.length - next.length; i++) {
        const j = isStack ? i : next.length + i
        if (prev[j])
          words.push({ address: prevBase + j * 4, before: prev[j], after: 0 })
      }
      for (const { address, length } of runs) {
        for (let a = address; a < address + length; a++) {
          if (!written.has(a))
            firstWrites.push(a)
        }
        onWrite(address, length)
      }
    }
    compare(data, nextData, false)
    compare(stack, nextStack, true)
    return {
      before: { data: data.length, stack: stack.length },
      after: { data: nextData.length, stack: nextStack.length },
      words,
      firstWrites,
    }
  }

  function apply(change: MemoryChange, direction: 'before' | 'after') {
    data = resize(data, change[direction].data, false)
    stack = resize(stack, change[direction].stack, true)
    const stackBase = STACK_TOP - stack.byteLength
    for (const word of change.words) {
      if (word.address >= stackBase && word.address < STACK_TOP)
        stack[(word.address - stackBase) / 4] = word[direction]
      else if (word.address >= DATA_SEG_START && word.address < DATA_SEG_START + data.byteLength)
        data[(word.address - DATA_SEG_START) / 4] = word[direction]
    }
    for (const address of change.firstWrites) {
      if (direction === 'before')
        written.delete(address)
      else
        written.add(address)
    }
  }

  function append(instruction: Instruction, change: MemoryChange) {
    apply(change, 'after')
    frames.push({ instruction, change })
    if (index < HISTORY_LIMIT) {
      index++
      return
    }
    const dropped = frames.shift()!
    firstStep++
    // Keep the event window at the oldest reachable step, independent of
    // the instruction limit. All later frames store only their own batch.
    const oldest = frames[0]
    oldest.change = undefined
    oldest.instruction.events = dropped.instruction.events.concat(oldest.instruction.events).slice(-EVENT_LOG_LIMIT)
  }

  function seek(target: number) {
    while (firstStep + index > target)
      apply(frames[index--].change!, 'before')
    while (firstStep + index < target)
      apply(frames[++index].change!, 'after')
  }

  function recentEvents() {
    const events: AdapterEvent[] = []
    for (let i = index; i >= 0 && events.length < EVENT_LOG_LIMIT; i--) {
      const batch = frames[i].instruction.events
      for (let j = batch.length - 1; j >= 0 && events.length < EVENT_LOG_LIMIT; j--)
        events.push(batch[j])
    }
    return events.reverse()
  }

  return {
    initialDataWords: data.length,
    get firstStep() { return firstStep },
    get position() { return firstStep + index },
    get lastStep() { return firstStep + frames.length - 1 },
    get current() { return frames[index].instruction },
    get data() { return data },
    get stack() { return stack },
    written,
    diffMemory,
    append,
    seek,
    recentEvents,
  }
}
