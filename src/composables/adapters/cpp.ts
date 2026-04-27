// src/composables/adapters/cpp.ts
import type { MaybeRefOrGetter } from 'vue'
import type { Tree } from 'web-tree-sitter'
import type {
  AdapterEvent,
  AdapterHandle,
  AdapterState,
  HaltEvent,
  StepEvent,
} from './types'
import { computed, ref, shallowRef, watch } from 'vue'
import { useCppInterpreter } from '../useCppInterpreter'
import { CONTRACT_VERSION, EVENT_LOG_LIMIT } from './types'

/**
 * CppAdapter — exposes the AdapterHandle contract over the existing
 * useCppInterpreter composable. v1 emits step + halt + error events; richer
 * per-allocation/write events are a planned follow-up that will instrument
 * evaluate.ts directly.
 */
export function useCppAdapter(tree: MaybeRefOrGetter<Tree | undefined>): AdapterHandle {
  const cpp = useCppInterpreter(tree)
  const ctx = cpp.context

  // Reactive event log — bounded ring buffer.
  const eventLog = shallowRef<AdapterEvent[]>([])
  let nextSeq = 0
  function emit(event: AdapterEvent): void {
    const next = eventLog.value.length >= EVENT_LOG_LIMIT
      ? eventLog.value.slice(eventLog.value.length - (EVENT_LOG_LIMIT - 1))
      : [...eventLog.value]
    next.push(event)
    eventLog.value = next
  }

  // Version ref — separate from the cpp memory's version because we want
  // to control invalidation timing (post-step, post-init, post-reset).
  const version = ref(0)

  // Frame ids assigned monotonically by adapter, indexed by callStack length.
  // (Not strictly needed for v1 since we don't emit scope/call events, but
  // the State exposes Frame[] for future consumers.)
  const frames = computed(() => {
    // eslint-disable-next-line ts/no-unused-expressions
    ctx.memoryVersion
    return ctx.callStack.map((_, i) => ({
      id: i,
      fnName: i === 0 ? 'main' : `frame${i}`,
      callSite: null,
    }))
  })

  const currentLocation = computed(() => {
    // eslint-disable-next-line ts/no-unused-expressions
    ctx.memoryVersion
    const node = ctx.currentNode
    if (!node)
      return null
    return {
      line: node.startPosition.row + 1,
      column: node.startPosition.column + 1,
      length: node.text.length,
    }
  })

  const adapterError = ref<AdapterState['error']>(null)

  const state: AdapterState = {
    get halted() { return !cpp.isActive.value },
    get currentLocation() { return currentLocation.value },
    get stdout() { return '' },
    get error() { return adapterError.value },
    get frames() { return frames.value },
    get allocations() {
      // eslint-disable-next-line ts/no-unused-expressions
      ctx.memoryVersion
      return ctx.memory.space.allocations
    },
  }

  function init(): void {
    eventLog.value = []
    nextSeq = 0
    adapterError.value = null
    try {
      cpp.init()
      version.value++
      emit({
        seq: nextSeq++,
        at: currentLocation.value,
        kind: 'step',
      } satisfies StepEvent)
    }
    catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      adapterError.value = { kind: 'parse', message, at: null }
      emit({
        seq: nextSeq++,
        at: null,
        kind: 'error',
        errorKind: 'parse',
        message,
      })
    }
  }

  function step() {
    try {
      const result = cpp.step()
      version.value++
      emit({
        seq: nextSeq++,
        at: currentLocation.value,
        kind: 'step',
      } satisfies StepEvent)
      if (result.done) {
        emit({
          seq: nextSeq++,
          at: currentLocation.value,
          kind: 'halt',
          reason: 'main-return',
        } satisfies HaltEvent)
      }
      return { done: result.done, hitBreakpoint: result.breakpoint ?? false }
    }
    catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      adapterError.value = { kind: 'runtime', message, at: currentLocation.value }
      emit({
        seq: nextSeq++,
        at: currentLocation.value,
        kind: 'error',
        errorKind: 'runtime',
        message,
      })
      version.value++
      return { done: true, hitBreakpoint: false }
    }
  }

  function reset(): void {
    cpp.reset()
    eventLog.value = []
    nextSeq = 0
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
    id: 'cpp',
    contractVersion: CONTRACT_VERSION,
    features: {
      semanticClass: 'byte-addressable',
      byteLevelMemory: true,
      registers: false,
      refcount: false,
      taggedValues: false,
      breakpoints: true,
      sourceLocations: true,
    },
    state,
    version,
    recentEvents: eventLog,
    query: {
      readByte(addr) {
        const buf = ctx.memory.space.buffer
        if (addr < 0 || addr >= buf.length)
          return null
        return buf[addr]
      },
      isByteWritten(addr) {
        const written = ctx.memory.space.bytesWritten
        if (!written || addr < 0 || addr >= written.length)
          return false
        return written[addr] === 1
      },
      findAllocation(addr) {
        return ctx.memory.findAllocation(addr) ?? null
      },
      describeByte(addr) {
        const d = ctx.memory.describeByte(addr)
        return d ?? null
      },
      readRegister() {
        throw new Error('cpp adapter has no register file')
      },
    },
    init,
    step,
    reset,
    dispose,
  }
}
