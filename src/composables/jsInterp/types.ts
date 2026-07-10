import type { Node as SyntaxNode } from 'web-tree-sitter'

// ── Value model ───────────────────────────────────────────────────
//
// Honest encodings, one per JS primitive kind plus a heap reference:
//   - number / string / boolean → the native JS primitive (they ARE the value)
//   - null                      → native `null` (JS null is genuinely null)
//   - undefined                 → the sentinel `{ undefined: true }`, NOT native
//     `undefined`. Native `undefined` is reserved for "no value / not found"
//     inside the walker (generator returns, absent map entries), so a variable
//     that genuinely holds `undefined` must be a distinguishable object.
//   - a heap object/array       → `{ ref: id }`, an identity handle into the heap
//     Map. Two bindings holding the same `{ ref }` alias the same object, so a
//     write through one is visible through the other (no value copy).
export interface JsUndefined { undefined: true }
export interface JsRef { ref: number }
export type JsValue = number | string | boolean | null | JsUndefined | JsRef

export const UNDEFINED: JsUndefined = { undefined: true }

export function isRef(v: JsValue): v is JsRef {
  return typeof v === 'object' && v !== null && 'ref' in v
}
export function isJsUndefined(v: JsValue): v is JsUndefined {
  return typeof v === 'object' && v !== null && 'undefined' in v
}

// ── Heap ──────────────────────────────────────────────────────────
//
// Objects and arrays both live here, keyed by a monotonic id. `props` is an
// insertion-ordered Map (JS object semantics); arrays use numeric-string keys
// ("0","1",…) plus a `length` entry, so an array is just an object with a
// length convention. Task 5's mark-and-sweep GC sweeps this Map directly.
export interface JsHeapObject {
  id: number
  kind: 'object' | 'array'
  props: Map<string, JsValue>
}

// ── Environment / call frames ─────────────────────────────────────
//
// A binding carries its declaration kind (for const-assign errors) and an
// `initialized` flag for the temporal dead zone: `let`/`const` are hoisted to
// the top of their block as uninitialized, and reading one before its
// declaration line executes throws a TDZ error.
export interface JsBinding {
  kind: 'let' | 'const'
  value: JsValue
  initialized: boolean
}

/** One lexical block scope. Innermost scope is last in a frame's `scopes`. */
export type JsScope = Map<string, JsBinding>

/**
 * A call frame. `frameId` is monotonic (global frame is id 0); `scopes` is the
 * block-scope chain for THIS frame only. There are NO parent-closure links:
 * name resolution consults the current frame's scopes then the global frame's
 * scopes — never the caller's — so a callee sees its own locals + globals but
 * not the caller's locals (flat teaching scope model).
 */
export interface JsFrame {
  frameId: number
  name: string
  scopes: JsScope[]
}

export interface JsFunctionDef {
  name: string
  params: string[]
  body: SyntaxNode
}

// ── Completion records ────────────────────────────────────────────
//
// Statement execution returns a completion so control flow (return/break/
// continue) threads through nested blocks without exceptions. `undefined`
// means normal fall-through.
export type Completion
  = | undefined
    | { type: 'return', value: JsValue }
    | { type: 'break' }
    | { type: 'continue' }

// ── Interpreter context ───────────────────────────────────────────
//
// UI-independent: no Vue here. Task 6's adapter wraps this and layers a
// reactive version counter on top (mirroring how jsspim wraps its module).
export interface JsHeap {
  readonly objects: Map<number, JsHeapObject>
  get: (id: number) => JsHeapObject | undefined
  alloc: (kind: 'object' | 'array') => JsHeapObject
}

export interface JsContext {
  functions: Record<string, JsFunctionDef>
  /** Call stack; `frames[0]` is always the global frame (frameId 0). */
  frames: JsFrame[]
  /** The outermost global scope (=== frames[0].scopes[0]); top-level bindings. */
  globals: JsScope
  heap: JsHeap
  /** Node the interpreter is paused at — drives editor highlight (Task 6). */
  currentNode?: SyntaxNode
  /** Accumulated console.log output. */
  stdout: string
  /** True once the program's top-level generator has run to completion. */
  halted: boolean
  /** Monotonic count of generator steps taken. */
  stepCount: number
  /** Next frame id to hand out (monotonic; global frame took 0). */
  nextFrameId: number
}

// ── Errors ────────────────────────────────────────────────────────
//
// All interpreter errors carry the offending node so the host can surface the
// source line. `line` is 1-based (matches the editor gutter), computed once at
// construction from the node's start row.
export class JsInterpreterError extends Error {
  line?: number
  constructor(
    message: string,
    public node?: SyntaxNode,
    public kind: 'runtime' | 'unsupported' | 'type' | 'reference' = 'runtime',
  ) {
    super(message)
    this.name = 'JsInterpreterError'
    if (node)
      this.line = node.startPosition.row + 1
  }
}

/** Referenced name that resolves to no binding — `x is not defined`. */
export class JsReferenceError extends JsInterpreterError {
  constructor(name: string, node?: SyntaxNode) {
    super(`${name} is not defined`, node, 'reference')
    this.name = 'JsReferenceError'
  }
}

/** Temporal dead zone — reading/assigning a hoisted-but-uninitialized binding. */
export class JsTDZError extends JsInterpreterError {
  constructor(name: string, node?: SyntaxNode) {
    super(`Cannot access '${name}' before initialization`, node, 'reference')
    this.name = 'JsTDZError'
  }
}

/** Assigning to a `const` binding. */
export class JsConstAssignError extends JsInterpreterError {
  constructor(name: string, node?: SyntaxNode) {
    super(`Assignment to constant variable '${name}'`, node, 'type')
    this.name = 'JsConstAssignError'
  }
}

/** Calling something that isn't a function — `x is not a function`. */
export class JsNotAFunctionError extends JsInterpreterError {
  constructor(label: string, node?: SyntaxNode) {
    super(`${label} is not a function`, node, 'type')
    this.name = 'JsNotAFunctionError'
  }
}

/**
 * A construct outside the teaching subset. The message always NAMES the
 * construct (e.g. "arrow function", "class declaration", "== operator") so the
 * user learns exactly what was rejected — not a bare node type.
 */
export class JsUnsupportedError extends JsInterpreterError {
  constructor(construct: string, node?: SyntaxNode) {
    super(`Unsupported: ${construct}`, node, 'unsupported')
    this.name = 'JsUnsupportedError'
  }
}
