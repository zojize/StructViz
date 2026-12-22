import type { MaybeRefOrGetter, Ref } from 'vue'
import type { Tree } from 'web-tree-sitter'
import type { AdapterError, AdapterEvent, AdapterHandle, AdapterState, ExecutionHistory } from '~/language-support/contract/adapter'
import { computed, shallowRef, toValue, watch } from 'vue'
import { CONTRACT_VERSION, EVENT_LOG_LIMIT } from '~/language-support/contract/adapter'
import { effectsFromEvents, emptyEffects } from '~/language-support/effects'
import { nodeLocation } from '~/language-support/sourceIdentifiers'
import { createJsInterpreter } from './runtime'
import { JsInterpreterError, JsUnsupportedError } from './runtime/types'
import { createJsSource, valueTarget } from './source'
import { jsValuesLens } from './values'

/** One private interpreter and the events needed to display its current step. */
function createRun() {
  const interpreter = createJsInterpreter()
  const ctx = interpreter.context
  let error: AdapterError | null = null
  let nextSeq = 0
  let events: AdapterEvent[] = []
  let batch: AdapterEvent[] = []

  function recordError(e: unknown, whenParsing: boolean): AdapterError {
    const message = e instanceof Error ? e.message : String(e)
    ctx.currentNode = e instanceof JsInterpreterError ? e.node : undefined
    ctx.halted = true
    const kind = e instanceof JsUnsupportedError
      ? 'unsupported'
      : whenParsing
        ? 'parse'
        : 'runtime'
    return { kind, message, at: nodeLocation(ctx.currentNode) }
  }

  function start(tree: Tree | undefined) {
    try {
      if (!tree)
        throw new Error('JavaScript grammar not ready')
      interpreter.init(tree)
      events.push({ seq: nextSeq++, at: nodeLocation(ctx.currentNode), kind: 'step' })
    }
    catch (e) {
      error = recordError(e, true)
      events.push({ seq: nextSeq++, at: error.at, kind: 'error', errorKind: error.kind, message: error.message })
    }
  }

  function advance() {
    try {
      interpreter.step()
    }
    catch (e) {
      error = recordError(e, false)
    }

    // Preserve the full batch, including partial effects on failure. The
    // operation's events precede its boundary, halt or error.
    batch = ctx.events.map(event => ({ ...event, seq: nextSeq++, at: null }))
    if (error) {
      batch.push({ seq: nextSeq++, at: error.at, kind: 'error', errorKind: error.kind, message: error.message })
    }
    else {
      const at = nodeLocation(ctx.currentNode)
      batch.push({ seq: nextSeq++, at, kind: 'step' })
      if (ctx.halted)
        batch.push({ seq: nextSeq++, at, kind: 'halt', reason: 'main-return' })
    }
    events = events.concat(batch).slice(-EVENT_LOG_LIMIT)
  }

  return {
    ctx,
    start,
    advance,
    get error() { return error },
    get events() { return events },
    get effects() {
      if (!ctx.stepCount)
        return emptyEffects()
      // Only the evaluator can distinguish reading a reference from
      // installing a new edge, and it also records scalar reads.
      return { ...effectsFromEvents(batch), reads: ctx.stepReads.map(valueTarget) }
    },
  }
}

const REPLAY_SLICE_MS = 8

export function useJsAdapter(code: Ref<string>, jsTree: MaybeRefOrGetter<Tree | undefined>, retainTree?: (tree: Tree) => () => void): AdapterHandle {
  const current = shallowRef({ run: createRun(), version: 0, lastStep: 0 })
  const version = computed(() => current.value.version)
  const context = () => current.value.run.ctx
  const values = jsValuesLens(context, version)
  const currentLocation = computed(() => nodeLocation(context().currentNode))
  const state: AdapterState = {
    get halted() { return context().halted },
    pc: null,
    get currentLocation() { return currentLocation.value },
    get stdout() { return context().stdout },
    get error() { return current.value.run.error },
  }

  let program: { tree: Tree, text: string, release?: () => void } | undefined
  function publish(run: ReturnType<typeof createRun>, lastStep: number) {
    current.value = { run, lastStep, version: version.value + 1 }
  }

  function init() {
    const previous = program
    const tree = toValue(jsTree)
    program = tree ? { tree, text: code.value, release: retainTree?.(tree) } : undefined
    const run = createRun()
    run.start(tree)
    publish(run, 0)
    previous?.release?.()
  }

  function step() {
    const { run, lastStep } = current.value
    if (!run.ctx.halted) {
      run.advance()
      publish(run, Math.max(lastStep, run.ctx.stepCount))
    }
    return { done: run.ctx.halted, hitBreakpoint: false }
  }

  const history: ExecutionHistory = {
    firstStep: 0,
    get position() { return context().stepCount },
    get lastStep() { return current.value.lastStep },
    seek(target, signal) {
      const from = current.value
      if (!program || program.text !== code.value || signal?.aborted || !Number.isSafeInteger(target)
        || target < 0 || target > from.lastStep || target === from.run.ctx.stepCount) {
        return
      }

      // Rebuild the generator against the leased tree. The live interpreter
      // remains usable while a long replay yields between batches.
      const replay = createRun()
      replay.start(program.tree)
      function resume(): void | Promise<void> {
        // A reset, edit or session change may have released the old tree.
        if (signal?.aborted || current.value !== from || program?.text !== code.value)
          return
        const deadline = performance.now() + REPLAY_SLICE_MS
        while (!replay.ctx.halted && replay.ctx.stepCount < target) {
          replay.advance()
          if (replay.ctx.stepCount < target && performance.now() >= deadline)
            return new Promise<void>(resolve => setTimeout(resolve, 0)).then(resume)
        }
        publish(replay, from.lastStep)
      }
      return resume()
    },
  }

  function reset() {
    const previous = program
    program = undefined
    publish(createRun(), 0)
    previous?.release?.()
  }

  const stopSourceWatch = watch(code, reset)
  function dispose() {
    stopSourceWatch()
    reset()
  }

  return {
    id: 'javascript',
    contractVersion: CONTRACT_VERSION,
    state,
    version,
    recentEvents: computed(() => current.value.run.events),
    source: createJsSource(state, values, jsTree, code, context),
    lastStep: computed(() => current.value.run.effects),
    memory: null,
    registers: null,
    disassembly: null,
    symbols: null,
    values,
    history,
    init,
    step,
    reset,
    dispose,
  }
}
