import type { Tree } from 'web-tree-sitter'
import type { JsContext, JsFrame, JsScope } from './types'
import { hoistScope, runProgram } from './evaluate'
import { createHeap } from './heap'

// Barrel the type surface for consumers (Task 6's adapter, tests). Runtime
// helpers/errors/UNDEFINED live in ./types and are imported from there directly
// until a consumer needs them re-exported here.
export type {
  JsBinding,
  JsContext,
  JsFrame,
  JsFunctionDef,
  JsHeap,
  JsHeapObject,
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
  const context: JsContext = {
    functions: {},
    frames: [frame],
    globals: scope,
    heap: createHeap(),
    currentNode: undefined,
    stdout: '',
    halted: true,
    stepCount: 0,
    nextFrameId: 1,
  }
  let gen: Generator<void, void> | undefined

  function reset(): void {
    const next = freshGlobalFrame()
    context.functions = {}
    context.frames = [next.frame]
    context.globals = next.scope
    context.heap = createHeap()
    context.currentNode = undefined
    context.stdout = ''
    context.halted = true
    context.stepCount = 0
    context.nextFrameId = 1
    gen = undefined
  }

  function init(tree: Tree): void {
    reset()
    const root = tree.rootNode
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
    const res = gen.next()
    context.stepCount++
    if (res.done) {
      context.halted = true
      return { done: true }
    }
    return { done: false }
  }

  return { context, init, step, reset }
}
