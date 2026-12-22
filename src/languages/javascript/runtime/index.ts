import type { Tree } from 'web-tree-sitter'
import type { InterpEvent, JsContext, JsFrame, JsScope } from './types'
import { hoistScope, runProgram } from './evaluate'
import { collectGarbage } from './gc'
import { createHeap } from './heap'

// Barrel the type surface for consumers (Task 6's adapter, tests). Runtime
// helpers/errors/UNDEFINED live in ./types and are imported from there directly
// until a consumer needs them re-exported here.
export type {
  InterpEvent,
  JsBinding,
  JsContext,
  JsFrame,
  JsFunctionDef,
  JsHeap,
  JsHeapObject,
  JsLoc,
  JsScope,
  JsValue,
} from './types'

export interface JsInterpreter {
  /** Live, UI-independent interpreter state (Task 6's adapter wraps this). */
  readonly context: JsContext
  /** Parse-tree in → reset + prime the top-level generator (does not step). */
  init: (tree: Tree) => void
  /** Advance to the next statement boundary. `done` once the program ends. */
  step: () => { done: boolean }
  /** Return to a fresh pre-init state (new heap, empty frames). */
  reset: () => void
}

function freshGlobalFrame(): { frame: JsFrame, scope: JsScope } {
  const scope: JsScope = new Map()
  return { frame: { frameId: 0, name: 'global', scopes: [scope] }, scope }
}

/**
 * Build a JS teaching-subset interpreter over a tree-sitter parse tree.
 *
 * Mirrors the cpp interpreter's shape (context + generator-based stepping) but
 * with an identity-keyed heap instead of a byte arena, and NO Vue — the context
 * is a plain object so `jsInterp/` stays UI-independent. `step()` advances one
 * statement boundary per call (each `yield` in evaluate.ts); after every step
 * the context reflects the paused program state (currentNode / frames / heap /
 * stdout), which Task 6 renders and Task 5 GCs against.
 */
export function createJsInterpreter(): JsInterpreter {
  const { frame, scope } = freshGlobalFrame()
  // The event batch is a stable array cleared IN PLACE each step (never
  // reassigned), so the `emit` closure — shared with the heap's alloc funnel —
  // always targets the live batch across steps and resets.
  const events: InterpEvent[] = []
  const emit = (event: InterpEvent): void => {
    events.push(event)
  }
  const context: JsContext = {
    functions: {},
    frames: [frame],
    globals: scope,
    heap: createHeap(emit),
    currentNode: undefined,
    stdout: '',
    halted: true,
    stepCount: 0,
    nextFrameId: 1,
    nextScopeId: 1,
    events,
    emit,
    pendingRoots: [],
  }
  let gen: Generator<void, void> | undefined

  function reset(): void {
    const next = freshGlobalFrame()
    context.functions = {}
    context.frames = [next.frame]
    context.globals = next.scope
    context.heap = createHeap(emit)
    context.currentNode = undefined
    context.stdout = ''
    context.halted = true
    context.stepCount = 0
    context.nextFrameId = 1
    context.nextScopeId = 1
    context.events.length = 0
    context.pendingRoots.length = 0
    gen = undefined
  }

  function init(tree: Tree): void {
    reset()
    const root = tree.rootNode
    context.globals.source = root
    // Hoist top-level function declarations (callable immediately) and
    // lexical declarations (uninitialized → TDZ) into the global scope, then
    // prime the generator over the program's statements.
    hoistScope(context, context.globals, root.namedChildren)
    gen = runProgram(root, context)
    context.halted = false
  }

  function step(): { done: boolean } {
    if (!gen || context.halted) {
      context.halted = true
      return { done: true }
    }
    // Fresh per-step event batch (cleared in place so the shared `emit`
    // closure keeps targeting it). Evaluation appends alloc/write/ref/stdout
    // during gen.next(), in occurrence order.
    context.events.length = 0
    const res = gen.next()
    context.stepCount++
    // Mark-and-sweep at the COMPLETED-statement boundary: mid-statement
    // temporaries are already unwound (the expression evaluator returned up
    // the JS stack before this yield), so nothing live is collected. Frees
    // are appended AFTER the statement's events and BEFORE the step boundary,
    // mirroring jsspim's per-step ordering.
    for (const id of collectGarbage(context))
      context.emit({ kind: 'free', id, reason: 'gc-unreachable' })
    if (res.done) {
      context.halted = true
      return { done: true }
    }
    return { done: false }
  }

  return { context, init, step, reset }
}
