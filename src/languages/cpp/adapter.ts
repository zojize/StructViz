import type { useCppInterpreter } from './runtime'
import type {
  AdapterEvent,
  AdapterHandle,
  AdapterState,
  HaltEvent,
  MemoryRegionView,
  StepEvent,
} from '~/language-support/contract/adapter'
import type { StepEffects } from '~/language-support/contract/effects'
import { computed, ref, shallowRef, watch } from 'vue'
import { CONTRACT_VERSION, EVENT_LOG_LIMIT } from '~/language-support/contract/adapter'
import { emptyEffects } from '~/language-support/effects'
import { nodeLocation } from '~/language-support/sourceIdentifiers'
import { MEMORY_SIZE } from './runtime/types'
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

/**
 * CppAdapter — exposes the AdapterHandle contract over an existing
 * useCppInterpreter instance. The caller constructs the composable and
 * passes it in; the adapter wraps it (does not own its lifecycle).
 *
 * Capability lenses: `memory` (switchable endianness, byte view). No
 * `registers`/`disassembly` (cpp isn't a register machine); `values`
 * (Task 3) and `symbols` (Task 5, narrows `values.roots()` rather than
 * re-walking envStack/globalEnv) round out the object/name views. Emits
 * step + halt + error events.
 */
export function useCppAdapter(cpp: ReturnType<typeof useCppInterpreter>): AdapterHandle {
  const ctx = cpp.context

  // Reactive event log — bounded ring buffer.
  const eventLog = shallowRef<AdapterEvent[]>([])
  const lastStep = shallowRef<StepEffects>(emptyEffects())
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

  const currentLocation = computed(() => {
    // eslint-disable-next-line ts/no-unused-expressions
    ctx.memoryVersion
    return nodeLocation(ctx.currentNode)
  })

  const adapterError = ref<AdapterState['error']>(null)

  // Shared byte-read implementations, wrapped by the memory lens below with
  // a self-tap per the reactivity rule (design §2.2).
  function readByteImpl(addr: number): number | null {
    const buf = ctx.memory.space.buffer
    if (addr < 0 || addr >= buf.length)
      return null
    return buf[addr]
  }
  function isByteWrittenImpl(addr: number): boolean {
    const written = ctx.memory.space.bytesWritten
    if (!written || addr < 0 || addr >= written.length)
      return false
    return written[addr] === 1
  }
  /**
   * Containment check against DEAD allocations, for the byte view's "dead"
   *  styling (cppValues.ts's `at()` excludes dead storage by design, so
   *  death is answered here instead). Plain linear scan over
   *  ctx.memory.space.allocations — not a sorted-base index like
   *  cppValues.ts's `liveAllocs()`/`findAllocContaining()`. Two reasons:
   *  (1) it mirrors `memory.ts`'s own `findAllocation`, the interpreter's
   *  ground-truth containment check, which is itself an unindexed linear
   *  scan over the same map; (2) allocation counts are bounded by
   *  MEMORY_SIZE (16KB) and, in practice, by the handful of allocations a
   *  teaching program creates — nowhere near the scale that would justify
   *  the binary-search index's bookkeeping (cppValues.ts pays for that
   *  index because `at()` is on the hot path for many derived views —
   *  roots, pointer resolution, referrers — this is a single byte-view
   *  predicate).
   */
  function isByteDeadImpl(addr: number): boolean {
    for (const alloc of ctx.memory.space.allocations.values()) {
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
    get halted() { return !cpp.isActive.value },
    get pc() { return null },
    get currentLocation() { return currentLocation.value },
    get stdout() { return '' },
    get error() { return adapterError.value },
  }

  function init(): void {
    lastStep.value = emptyEffects()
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
    const previous = new Uint8Array(ctx.memory.space.buffer)
    lastStep.value = emptyEffects()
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
    finally {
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
      lastStep.value = { reads: operands('read'), writes: operands('write'), changes }
    }
  }

  function reset(): void {
    cpp.reset()
    lastStep.value = emptyEffects()
    eventLog.value = []
    nextSeq = 0
    adapterError.value = null
    version.value++
  }

  const stopMemoryWatch = watch(() => ctx.memoryVersion, () => {
    version.value++
  })

  function dispose(): void {
    reset()
    stopMemoryWatch()
  }

  return {
    id: 'cpp',
    contractVersion: CONTRACT_VERSION,
    state,
    version,
    recentEvents: eventLog,
    source: null,
    lastStep,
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
        cpp.setEndianness(e)
      },
      get currentEndianness() {
        void version.value
        return ctx.endianness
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
    dispose,
  }
}
