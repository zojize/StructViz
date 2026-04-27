// src/composables/adapters/mips-subset.ts
import type { useMipsInterpreter } from '../mips'
import type {
  AdapterError,
  AdapterEvent,
  AdapterHandle,
  AdapterState,
  ErrorEvent,
  HaltEvent,
  StdoutEvent,
  StepEvent,
} from './types'
import { computed, ref, shallowRef, watch } from 'vue'
import { CONTRACT_VERSION, EVENT_LOG_LIMIT } from './types'

/**
 * MipsSubsetAdapter — wraps an existing useMipsInterpreter instance as an
 * AdapterHandle. The caller constructs the composable and passes it in; the
 * adapter wraps it (does not own its lifecycle).
 *
 * Declares register support; emits step + halt + error + stdout events.
 * The hand-written subset is the canonical reference adapter; a future
 * mips-jsspim adapter will target the same contract.
 */
export function useMipsSubsetAdapter(mips: ReturnType<typeof useMipsInterpreter>): AdapterHandle {
  const ctx = mips.context
  const mem = mips.memory

  const eventLog = shallowRef<AdapterEvent[]>([])
  let nextSeq = 0
  function emit(event: AdapterEvent): void {
    const next = eventLog.value.length >= EVENT_LOG_LIMIT
      ? eventLog.value.slice(eventLog.value.length - (EVENT_LOG_LIMIT - 1))
      : [...eventLog.value]
    next.push(event)
    eventLog.value = next
  }

  const version = ref(0)

  // Mapped adapter error (adds `kind` and `at` fields expected by AdapterState).
  const adapterError = ref<AdapterError | null>(null)

  const currentLocation = computed(() => {
    // eslint-disable-next-line ts/no-unused-expressions
    ctx.memoryVersion
    return ctx.currentLine === undefined ? null : { line: ctx.currentLine }
  })

  const state: AdapterState = {
    get halted() {
      // mips is "halted" when the program has explicitly halted OR has not
      // yet been init'd (parser failed / no program loaded).
      return ctx.halted || !ctx.program
    },
    get currentLocation() { return currentLocation.value },
    get stdout() { return ctx.stdout },
    get error() { return adapterError.value },
    get frames() { return [] },
    get allocations() { return mem.space.allocations },
  }

  // Track stdout deltas so we emit StdoutEvent on grow.
  let lastStdout = ''

  function init(): void {
    eventLog.value = []
    nextSeq = 0
    lastStdout = ''
    adapterError.value = null
    mips.init()
    version.value++
    if (mips.error.value) {
      const rawErr = mips.error.value
      adapterError.value = {
        kind: 'parse',
        message: rawErr.message,
        at: rawErr.line === undefined ? null : { line: rawErr.line },
      }
      emit({
        seq: nextSeq++,
        at: adapterError.value.at,
        kind: 'error',
        errorKind: 'parse',
        message: rawErr.message,
      } satisfies ErrorEvent)
      return
    }
    emit({
      seq: nextSeq++,
      at: currentLocation.value,
      kind: 'step',
    } satisfies StepEvent)
  }

  function step() {
    const result = mips.step()
    version.value++
    // Stdout delta → emit a stdout event before the step event so consumers
    // see causally ordered events.
    if (ctx.stdout.length > lastStdout.length) {
      const text = ctx.stdout.slice(lastStdout.length)
      lastStdout = ctx.stdout
      emit({
        seq: nextSeq++,
        at: currentLocation.value,
        kind: 'stdout',
        text,
      } satisfies StdoutEvent)
    }
    emit({
      seq: nextSeq++,
      at: currentLocation.value,
      kind: 'step',
    } satisfies StepEvent)
    if (mips.error.value) {
      const rawErr = mips.error.value
      adapterError.value = {
        kind: 'runtime',
        message: rawErr.message,
        at: currentLocation.value,
      }
      emit({
        seq: nextSeq++,
        at: currentLocation.value,
        kind: 'error',
        errorKind: 'runtime',
        message: rawErr.message,
      } satisfies ErrorEvent)
      return { done: true, hitBreakpoint: false }
    }
    if (ctx.halted) {
      emit({
        seq: nextSeq++,
        at: currentLocation.value,
        kind: 'halt',
        reason: 'exit',
      } satisfies HaltEvent)
    }
    return { done: result.done, hitBreakpoint: false }
  }

  function reset(): void {
    mips.reset()
    eventLog.value = []
    nextSeq = 0
    lastStdout = ''
    adapterError.value = null
    version.value++
  }

  function dispose(): void {
    reset()
  }

  watch(() => ctx.memoryVersion, () => {
    version.value++
  })

  return {
    id: 'mips-subset',
    contractVersion: CONTRACT_VERSION,
    features: {
      semanticClass: 'byte-addressable',
      byteLevelMemory: true,
      registers: true,
      refcount: false,
      taggedValues: false,
      breakpoints: false,
      sourceLocations: true,
    },
    state,
    version,
    recentEvents: eventLog,
    query: {
      readByte(addr) {
        const buf = mem.space.buffer
        if (addr < 0 || addr >= buf.length)
          return null
        return buf[addr]
      },
      isByteWritten(addr) {
        const written = mem.space.bytesWritten
        if (!written || addr < 0 || addr >= written.length)
          return false
        return written[addr] === 1
      },
      findAllocation(addr) {
        return mem.findAllocation(addr) ?? null
      },
      describeByte(addr) {
        const d = mem.describeByte(addr)
        return d ?? null
      },
      readRegister(name) {
        return mem.readRegister(name)
      },
    },
    init,
    step,
    reset,
    dispose,
  }
}
