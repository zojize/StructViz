import type { Node as SyntaxNode, Tree } from 'web-tree-sitter'
import type { InterpEvent, JsContext, JsFrame, JsScope } from './types'
import { hoistScope, runProgram } from './evaluate'
import { collectGarbage } from './gc'
import { createHeap } from './heap'
import { identifierName } from './syntax'
import { JsInterpreterError } from './types'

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
  return { frame: { frameId: 0, name: 'global', scopes: [scope], pendingAccesses: [] }, scope }
}

function checkSyntax(root: SyntaxNode): void {
  if (root.hasError) {
    let node = root
    while (!node.isError && !node.isMissing) {
      // Missing punctuation can be an anonymous child.
      const child = node.children.find(child => child.hasError)
      if (!child)
        break
      node = child
    }
    const message = node.isMissing ? `Expected '${node.type}'` : `Syntax error near '${node.text.slice(0, 40)}'`
    throw new JsInterpreterError(message, node, 'parse')
  }

  const source = root.text
  const kinds = ['assignment_expression']
  if (source.includes('_'))
    kinds.push('number')
  if (source.includes('\\u'))
    kinds.push('identifier', 'property_identifier', 'shorthand_property_identifier')
  for (const node of root.descendantsOfType(kinds)) {
    if (node.type === 'assignment_expression') {
      // The grammar accepts `let = 1` as a non-strict assignment.
      const target = node.childForFieldName('left')!
      if (target.type === 'identifier' && identifierName(target) === 'let')
        throw new JsInterpreterError('Expected a variable name after \'let\'', target, 'parse')
    }
    else if (node.type === 'number') {
      // A separator anywhere in a legacy leading-zero literal is invalid.
      // A single zero can still precede a fraction, exponent or radix prefix.
      const raw = node.text
      if (/^0[\d_]/.test(raw) && raw.includes('_'))
        throw new JsInterpreterError('Invalid numeric separator in a leading-zero number', node, 'parse')
    }
    else {
      identifierName(node)
    }
  }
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
    frames: [frame],
    globals: scope,
    heap: createHeap(emit),
    currentNode: undefined,
    statementAccesses: [],
    stepReads: [],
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
    context.frames = [next.frame]
    context.globals = next.scope
    context.heap = createHeap(emit)
    context.currentNode = undefined
    context.statementAccesses = []
    context.stepReads.length = 0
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
    checkSyntax(root)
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
    context.stepReads.length = 0
    // A throw can leave writes and output behind. Count it so callers can
    // return to the state immediately before the failed operation.
    context.stepCount++
    const res = gen.next()
    // Suspended expressions and frame returns are still live at this yield.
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
