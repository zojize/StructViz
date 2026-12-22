import type { MaybeRefOrGetter, Ref } from 'vue'
import type { Tree } from 'web-tree-sitter'
import type {
  AdapterError,
  AdapterEvent,
  AdapterHandle,
  AdapterState,
  AllocEvent,
  ErrorEvent,
  FreeEvent,
  HaltEvent,
  RefEvent,
  StdoutEvent,
  StepEvent,
  WriteEvent,
} from '~/language-support/contract/adapter'
import type { StepEffects } from '~/language-support/contract/effects'
import { computed, ref, shallowRef, toValue, watch } from 'vue'
import { CONTRACT_VERSION, EVENT_LOG_LIMIT } from '~/language-support/contract/adapter'
import { effectsFromEvents, emptyEffects } from '~/language-support/effects'
import { nodeLocation } from '~/language-support/sourceIdentifiers'
import { createJsInterpreter } from './runtime'
import { JsInterpreterError, JsUnsupportedError } from './runtime/types'
import { createJsSource, valueTarget } from './source'
import { jsValuesLens } from './values'

/**
 * Publish the interpreter's store and source locations together after each step.
 * Batch events precede the step boundary, followed by a halt on completion.
 */
export function useJsAdapter(code: Ref<string>, jsTree: MaybeRefOrGetter<Tree | undefined>, retainTree?: (tree: Tree) => () => void): AdapterHandle {
  const interp = createJsInterpreter()
  const ctx = interp.context
  let releaseTree: (() => void) | undefined

  // Reactive event log — bounded ring buffer (identical policy to cpp/jsspim).
  const eventLog = shallowRef<AdapterEvent[]>([])
  const lastStep = shallowRef<StepEffects>(emptyEffects())
  let stepBatch: AdapterEvent[] | null = null
  let nextSeq = 0
  function emit(event: AdapterEvent): void {
    stepBatch?.push(event)
    const next = eventLog.value.length >= EVENT_LOG_LIMIT
      ? eventLog.value.slice(eventLog.value.length - (EVENT_LOG_LIMIT - 1))
      : [...eventLog.value]
    next.push(event)
    eventLog.value = next
  }

  // The interpreter context is a plain object (no Vue) — this ref is the sole
  // reactivity source. Bumped after init/step/reset; the values lens self-taps
  // it (design §2.2), and the state getters below tap it so panes/terminal
  // track without a manual `void version.value` at every call site.
  const version = ref(0)

  const adapterError = ref<AdapterState['error']>(null)

  const currentLocation = computed(() => {
    void version.value
    return nodeLocation(ctx.currentNode)
  })

  const valuesLens = jsValuesLens(interp, version)

  const state: AdapterState = {
    get halted() {
      void version.value
      return ctx.halted
    },
    // JS has no program counter concept (mirrors cpp).
    get pc() { return null },
    get currentLocation() { return currentLocation.value },
    get stdout() {
      void version.value
      return ctx.stdout
    },
    get error() { return adapterError.value },
  }

  function recordError(e: unknown, whenParsing: boolean): AdapterError {
    const message = e instanceof Error ? e.message : String(e)
    ctx.currentNode = e instanceof JsInterpreterError ? e.node : undefined
    const kind = e instanceof JsUnsupportedError
      ? 'unsupported'
      : whenParsing
        ? 'parse'
        : 'runtime'
    return { kind, message, at: nodeLocation(ctx.currentNode) }
  }

  /**
   * Drain the interpreter's per-step event batch (`context.events`) into the
   * AdapterEvent ring, 1:1 in emit order. `JsLoc` is structurally a `Loc`
   * ({ key, address:null }) so it passes straight through; `at` is always null
   * (JS editor highlight rides `currentNode`, not per-event locations —
   * jsspim's convention). The interpreter clears this batch at the START of the
   * next step(), so a drained batch is never re-drained.
   *
   * Called after a SUCCESSFUL step (before the step boundary event) and also in
   * the error path: a throwing step leaves a PARTIAL, un-swept batch (step()
   * cleared it at entry, evaluation appended up to the throw, GC never ran), and
   * those partial writes/refs/allocs are true statements about what the failed
   * step did — so they are re-emitted BEFORE the error event (controller item 3).
   */
  function drainEvents(): void {
    for (const ev of ctx.events) {
      switch (ev.kind) {
        case 'alloc':
          emit({ seq: nextSeq++, at: null, kind: 'alloc', id: ev.id, loc: ev.loc, label: ev.label } satisfies AllocEvent)
          break
        case 'write':
          emit({ seq: nextSeq++, at: null, kind: 'write', target: ev.target } satisfies WriteEvent)
          break
        case 'ref':
          emit({ seq: nextSeq++, at: null, kind: 'ref', from: ev.from, to: ev.to } satisfies RefEvent)
          break
        case 'free':
          emit({ seq: nextSeq++, at: null, kind: 'free', id: ev.id, reason: ev.reason } satisfies FreeEvent)
          break
        case 'stdout':
          emit({ seq: nextSeq++, at: null, kind: 'stdout', text: ev.text } satisfies StdoutEvent)
          break
      }
    }
  }

  function init(): void {
    lastStep.value = emptyEffects()
    stepBatch = null
    eventLog.value = []
    nextSeq = 0
    adapterError.value = null
    const tree = toValue(jsTree)
    if (!tree) {
      // Grammar not loaded yet, or JS not the active language — nothing to
      // parse. Stay halted; surface a parse-style error so the terminal shows
      // why stepping is inert rather than silently no-op'ing.
      const message = 'JavaScript grammar not ready'
      adapterError.value = { kind: 'parse', message, at: null }
      emit({ seq: nextSeq++, at: null, kind: 'error', errorKind: 'parse', message } satisfies ErrorEvent)
      version.value++
      return
    }
    const releasePreviousTree = releaseTree
    releaseTree = retainTree?.(tree)
    try {
      // init() hoists top-level declarations (can throw JsUnsupportedError on an
      // out-of-subset param) and primes the generator without stepping.
      interp.init(tree)
      version.value++
      emit({ seq: nextSeq++, at: currentLocation.value, kind: 'step' } satisfies StepEvent)
    }
    catch (e) {
      const { kind, message, at } = recordError(e, true)
      ctx.halted = true
      adapterError.value = { kind, message, at }
      emit({ seq: nextSeq++, at, kind: 'error', errorKind: kind, message } satisfies ErrorEvent)
      version.value++
    }
    finally {
      releasePreviousTree?.()
    }
  }

  function step() {
    lastStep.value = emptyEffects()
    if (ctx.halted)
      return { done: true, hitBreakpoint: false }
    stepBatch = []
    try {
      const result = interp.step()
      version.value++
      // Batch events BEFORE the step boundary (the ordering invariant).
      drainEvents()
      emit({ seq: nextSeq++, at: currentLocation.value, kind: 'step' } satisfies StepEvent)
      if (result.done) {
        emit({ seq: nextSeq++, at: currentLocation.value, kind: 'halt', reason: 'main-return' } satisfies HaltEvent)
      }
      // No breakpoint concept in the JS subset.
      return { done: result.done, hitBreakpoint: false }
    }
    catch (e) {
      // Re-emit the partial batch this failed step produced, THEN the error
      // (controller item 3 — see drainEvents). Mark halted so the UI stops:
      // the thrown generator would otherwise report done on its next .next(),
      // wasting a step and briefly reading as still-active.
      drainEvents()
      ctx.halted = true
      const { kind, message, at } = recordError(e, false)
      adapterError.value = { kind, message, at }
      version.value++
      emit({ seq: nextSeq++, at, kind: 'error', errorKind: kind, message } satisfies ErrorEvent)
      return { done: true, hitBreakpoint: false }
    }
    finally {
      // Reference events also describe new edges (e.g. push). Only evaluation
      // can distinguish those edges from actual reads, including scalar ones.
      lastStep.value = { ...effectsFromEvents(stepBatch ?? []), reads: ctx.stepReads.map(valueTarget) }
      stepBatch = null
    }
  }

  function reset(): void {
    interp.reset()
    releaseTree?.()
    releaseTree = undefined
    lastStep.value = emptyEffects()
    stepBatch = null
    eventLog.value = []
    nextSeq = 0
    adapterError.value = null
    version.value++
  }

  // The old program no longer describes the editor after an edit/template change.
  // Clear its store as well as execution; the session initializes from the new tree.
  const stopSourceWatch = watch(code, reset)

  function dispose(): void {
    reset()
    stopSourceWatch()
  }

  return {
    id: 'javascript',
    contractVersion: CONTRACT_VERSION,
    state,
    version,
    recentEvents: eventLog,
    source: createJsSource(state, valuesLens, jsTree, code, ctx),
    lastStep,
    // Object-graph producer: the DS view / FieldTable / pointer arrows are the
    // only surface. Bytes, registers, disassembly, and symbols have no honest
    // vocabulary for a JS heap (design §3.1).
    memory: null,
    registers: null,
    disassembly: null,
    symbols: null,
    values: valuesLens,
    init,
    step,
    reset,
    dispose,
  }
}
