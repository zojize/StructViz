import type { useCppInterpreter } from './runtime'
import type {
  AdapterEvent,
  AdapterHandle,
  AdapterState,
  ExecutionHistory,
  MemoryRegionView,
  StepResult,
} from '~/language-support/contract/adapter'
import type { StepEffects } from '~/language-support/contract/effects'
import { computed, shallowRef } from 'vue'
import { CONTRACT_VERSION, EVENT_LOG_LIMIT } from '~/language-support/contract/adapter'
import { emptyEffects } from '~/language-support/effects'
import { canSeek, replayToStep } from '~/language-support/history'
import { nodeLocation } from '~/language-support/sourceIdentifiers'
import { InterpreterError, MEMORY_SIZE } from './runtime/types'
import { cppValuesLens } from './values'

/**
 * Stack + heap regions: cpp's runtime convention is stack growing up from
 *  byte 0 and heap growing down from MEMORY_SIZE; we surface the split so
 *  the byte view can present them as parallel columns (matching the
 *  pre-region UI).
 */
const CPP_REGIONS: readonly MemoryRegionView[] = Object.freeze([
  { id: 'stack', base: 0, size: MEMORY_SIZE / 2, label: 'stack', initialAddress: 100 },
  { id: 'heap', base: MEMORY_SIZE / 2, size: MEMORY_SIZE / 2, label: 'heap', scrollAnchor: 'end' },
])

type Interpreter = ReturnType<typeof useCppInterpreter>
type Run = Pick<Interpreter, 'context' | 'step'>

function stepEffects(ctx: Interpreter['context'], previous: Uint8Array): StepEffects {
  const buffer = ctx.memory.space.buffer
  const changes: Array<{ kind: 'byte', address: number, length: number }> = []
  let start = -1
  for (let i = 0; i <= buffer.length; i++) {
    const changed = i < buffer.length && buffer[i] !== previous[i]
    if (changed && start < 0)
      start = i
    if (!changed && start >= 0) {
      changes.push({ kind: 'byte', address: start, length: i - start })
      start = -1
    }
  }
  const operands = (kind: 'read' | 'write') => ctx.trace.step
    .filter(access => access.kind === kind)
    .map(({ address, length }) => ({ kind: 'byte' as const, address, length }))
  return { reads: operands('read'), writes: operands('write'), changes }
}

function createTrace() {
  return {
    position: 0,
    nextSeq: 0,
    events: [] as AdapterEvent[],
    error: null as AdapterState['error'],
    effects: emptyEffects(),
  }
}

function recordStep(run: Run, trace: ReturnType<typeof createTrace>, outputStart: number, done = false) {
  const at = trace.error ? trace.error.at : nodeLocation(run.context.currentNode)
  const batch: AdapterEvent[] = []
  // Output belongs to this step, even if a later operand failed.
  if (run.context.stdout.length > outputStart)
    batch.push({ seq: trace.nextSeq++, at, kind: 'stdout', text: run.context.stdout.slice(outputStart) })
  if (trace.error) {
    batch.push({ seq: trace.nextSeq++, at, kind: 'error', errorKind: trace.error.kind, message: trace.error.message })
  }
  else {
    batch.push({ seq: trace.nextSeq++, at, kind: 'step' })
    if (done)
      batch.push({ seq: trace.nextSeq++, at, kind: 'halt', reason: 'main-return' })
  }
  trace.events = trace.events.concat(batch).slice(-EVENT_LOG_LIMIT)
}

function advance(run: Run, trace: ReturnType<typeof createTrace>, captureEffects = true): StepResult {
  // Only the destination of a seek needs a comparison of the full address space.
  const previous = captureEffects ? run.context.memory.space.buffer.slice() : null
  const outputStart = run.context.stdout.length
  trace.position++
  let result: StepResult
  try {
    const { done, breakpoint } = run.step()
    result = { done, hitBreakpoint: breakpoint }
  }
  catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    const at = nodeLocation(run.context.currentNode)
    const kind = e instanceof InterpreterError && e.kind === 'unsupported' ? 'unsupported' : 'runtime'
    trace.error = { kind, message, at }
    result = { done: true, hitBreakpoint: false }
  }
  recordStep(run, trace, outputStart, result.done)
  if (previous)
    trace.effects = stepEffects(run.context, previous)
  return result
}

export function useCppAdapter(cpp: Interpreter): AdapterHandle {
  const current = shallowRef({ trace: createTrace(), version: 0, lastStep: 0 })
  const version = computed(() => current.value.version)
  function publish(trace: ReturnType<typeof createTrace>, lastStep: number) {
    current.value = { trace, lastStep, version: version.value + 1 }
  }

  // Shared byte-read implementations, wrapped by the memory lens below with
  // a self-tap per the reactivity rule (design §2.2).
  function readByteImpl(addr: number): number | null {
    const buf = cpp.context.memory.space.buffer
    if (addr < 0 || addr >= buf.length)
      return null
    return buf[addr]
  }
  function isByteWrittenImpl(addr: number): boolean {
    const written = cpp.context.memory.space.bytesWritten
    if (!written || addr < 0 || addr >= written.length)
      return false
    return written[addr] === 1
  }
  // The values lens excludes freed storage, but the byte view still shows it.
  function isByteDeadImpl(addr: number): boolean {
    for (const alloc of cpp.context.memory.space.allocations.values()) {
      if (alloc.dead && addr >= alloc.base && addr < alloc.base + alloc.size)
        return true
    }
    return false
  }

  /**
   * Values lens — constructed once and shared by both the `values` return
   *  field and the symbols lens below (which narrows its `roots()` output
   *  instead of re-deriving allocation/size lookups from envStack itself).
   */
  const valuesLens = cppValuesLens(cpp, version)

  /**
   * Symbols lens (design §2.1) — built over `values.roots()` rather than
   *  re-walking envStack/globalEnv + findAllocation directly. roots() already
   *  does that exact walk (dead-allocation exclusion, sub-cell exclusion,
   *  innermost-first ordering, address + size resolution) to build ValueNode
   *  trees; reusing it avoids duplicating that layout math a second time.
   *  Two adjustments narrow roots() down to "in scope for naming":
   *   - 'caller' frame roots (dimmed, still shown in the DS view) are
   *     excluded — naming a caller's variable is exactly what 'in-scope'
   *     rules out here, even though the allocation itself is still live.
   *   - heap roots are excluded too, but for free: they're anonymous
   *     (varName null), so the varName filter drops them without a
   *     separate scope check.
   */
  function inScopeSymbolRoots() {
    return valuesLens.roots().filter(r => r.scope !== 'caller' && r.varName != null)
  }

  function nameAtImpl(address: number): { name: string, offset: number } | null {
    for (const root of inScopeSymbolRoots()) {
      const base = root.loc.address
      if (base != null && address >= base && address < base + root.size)
        return { name: root.varName!, offset: address - base }
    }
    return null
  }

  function addrOfImpl(name: string): number | null {
    return inScopeSymbolRoots().find(r => r.varName === name)?.loc.address ?? null
  }

  const state: AdapterState = {
    get halted() {
      void version.value
      return !cpp.isActive
    },
    get pc() { return null },
    get currentLocation() { return current.value.trace.events.at(-1)?.at ?? null },
    get stdout() {
      void version.value
      return cpp.context.stdout
    },
    get error() { return current.value.trace.error },
  }

  function init(): void {
    const trace = createTrace()
    try {
      cpp.init()
    }
    catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      // Global initializers execute during init and can fail at runtime.
      const kind = e instanceof InterpreterError && (e.kind === 'runtime' || e.kind === 'unsupported') ? e.kind : 'parse'
      trace.error = { kind, message, at: nodeLocation(cpp.context.currentNode) }
    }
    recordStep(cpp, trace, 0)
    publish(trace, 0)
  }

  function step() {
    if (state.halted)
      return { done: true, hitBreakpoint: false }
    const { trace, lastStep } = current.value
    const result = advance(cpp, trace)
    publish(trace, Math.max(lastStep, trace.position))
    return result
  }

  const history: ExecutionHistory = {
    firstStep: 0,
    get position() { return current.value.trace.position },
    get lastStep() { return current.value.lastStep },
    seek(target, signal) {
      if (!canSeek(history, target, signal))
        return
      const from = current.value
      const position = from.trace.position
      const run = cpp.fork()
      const trace = createTrace()
      recordStep(run, trace, 0)
      return replayToStep(target, {
        isCurrent: () => !signal?.aborted && current.value.trace === from.trace && from.trace.position === position,
        advance: (finalStep) => {
          // The byte-order control remains available between replay batches.
          if (finalStep)
            run.setEndianness(cpp.context.endianness)
          return advance(run, trace, finalStep).done
        },
        publish() {
          cpp.adopt(run)
          publish(trace, from.lastStep)
        },
      })
    },
  }

  function reset(): void {
    cpp.reset()
    publish(createTrace(), 0)
  }

  return {
    id: 'cpp',
    contractVersion: CONTRACT_VERSION,
    state,
    version,
    recentEvents: computed(() => current.value.trace.events),
    source: null,
    lastStep: computed(() => current.value.trace.effects),
    history,
    memory: {
      reserved: [{ base: 0, size: 1, label: 'NULL' }],
      get regions() {
        void version.value
        return CPP_REGIONS
      },
      readByte(addr) {
        void version.value
        return readByteImpl(addr)
      },
      isByteWritten(addr) {
        void version.value
        return isByteWrittenImpl(addr)
      },
      isByteDead(addr) {
        void version.value
        return isByteDeadImpl(addr)
      },
      endianness: 'switchable',
      setEndianness(e) {
        if (cpp.context.endianness === e)
          return
        cpp.setEndianness(e)
        publish(current.value.trace, current.value.lastStep)
      },
      get currentEndianness() {
        void version.value
        return cpp.context.endianness
      },
    },
    registers: null,
    disassembly: null,
    symbols: {
      nameAt(address) {
        void version.value
        return nameAtImpl(address)
      },
      addrOf(name) {
        void version.value
        return addrOfImpl(name)
      },
    },
    values: valuesLens,
    init,
    step,
    reset,
    dispose: reset,
  }
}
