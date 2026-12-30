import type { Node as SyntaxNode } from 'web-tree-sitter'
import type { ArrowFieldMeta } from '~/composables/vizAnnotations'
import type { GridLayoutHint } from '~/language-support/contract/values'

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
  /** Constructor identity, absent for plain object literals. */
  className?: string
  props: Map<string, JsValue>
  /**
   * Per-property `@arrow-*` hints, keyed by property name. Stamped at creation
   * from `/** @arrow-… *\/` comments preceding a property in the source object
   * literal (the JS analog of a cpp struct-field JSDoc) and travelling with the
   * object's identity thereafter. Only allocated when at least one property is
   * annotated — an un-annotated literal leaves this `undefined`. The values lens
   * translates each entry into an `EdgeHint` on the pointer leaf.
   */
  fieldHints?: Map<string, ArrowFieldMeta>
  /**
   * Container-layout hint (`@viz-layout grid …`) stamped when an ARRAY literal is
   * bound in a lexical declaration whose preceding comment carries the hint. Pure
   * metadata — it never participates in the value/ref flow, so (like `fieldHints`)
   * it is invisible to GC marking and unaffected by yields. Only arrays are ever
   * stamped; the values lens copies it onto the array root card.
   */
  layout?: GridLayoutHint
}

// ── Environment / call frames ─────────────────────────────────────
//
// A binding carries its declaration kind (for const-assign errors) and an
// `initialized` flag for the temporal dead zone: `let`/`const` are hoisted to
// the top of their block as uninitialized, and reading one before its
// declaration line executes throws a TDZ error.
export interface JsBinding {
  loc?: JsLoc
  declaration?: SyntaxNode
  kind: 'let' | 'const'
  value: JsValue
  initialized: boolean
}

/** One lexical block scope. Innermost scope is last in a frame's `scopes`. */
export type JsScope = Map<string, JsBinding> & {
  blockId?: number
  source?: SyntaxNode
  functions?: Map<string, JsFunctionDef>
  /** Classes have lexical lifetime; null marks a declaration still in its TDZ. */
  classes?: Map<string, JsClassDef | null>
}

export interface JsClassDef {
  name: string
  constructor: SyntaxNode | null
  enclosingNames?: ReadonlySet<string>
}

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
  /** Block unsupported captures before lookup reaches a same-named global. */
  enclosingNames?: ReadonlySet<string>
  /** Inputs to the current expression survive steps in a nested call. */
  pendingAccesses: JsAccess[]
  /** Present only while paused at an explicit return statement. */
  returnValue?: JsValue
}

export interface JsFunctionDef {
  name: string
  params: SyntaxNode[]
  body: SyntaxNode
  enclosingNames?: ReadonlySet<string>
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

// ── Interpreter event log ─────────────────────────────────────────
//
// Per-step batch of neutral events the interpreter records during evaluation,
// drained by Task 6's adapter and re-emitted 1:1 into its AdapterEvent ring.
// These are deliberately self-contained (jsInterp is the lower layer, adapters
// wrap it) but their field names line up with the adapter's payloads so the
// map is trivial: each InterpEvent → one AdapterEvent by adding { seq, at:null }.
//
// `JsLoc` is structurally a subset of the adapter's `Loc` ({ key, address:null }),
// so Task 6 can hand these straight through without a transform.

/** A synthetic location key. `address` is always null — JS values have no byte address. */
export interface JsLoc {
  key: string
  address: null
}

/** Heap object/array Loc: `#<id>`. */
export function heapLoc(id: number): JsLoc {
  return { key: `#${id}`, address: null }
}

/** Current-scope binding Loc: `f<frameId>:<name>` (global frame is id 0). */
export function bindingLoc(frameId: number, name: string, blockId?: number): JsLoc {
  return { key: blockId === undefined ? `f${frameId}:${name}` : `f${frameId}:s${blockId}:${name}`, address: null }
}

/**
 * A field target = the CONTAINING location's Loc + a path to the written/read
 * field (mirrors ValueNode.path / the adapter's WriteEvent field variant). A
 * binding is its own location, so its path is empty (`[]`); an object property
 * carries the object's `#id` loc + `[prop]`.
 */
export interface JsFieldTarget {
  kind: 'field'
  loc: JsLoc
  path: (string | number)[]
}

export interface JsAccess {
  kind: 'read' | 'write'
  target: JsFieldTarget
  node: SyntaxNode
}

/** Heap allocation (object/array literal creation) — from the heap.alloc funnel. */
export interface InterpAllocEvent {
  kind: 'alloc'
  id: number
  loc: JsLoc
  label: 'Object' | 'Array'
}
/** A binding or property/index write (assignment or declaration init). */
export interface InterpWriteEvent {
  kind: 'write'
  target: JsFieldTarget
}
/** A read (binding/property/index) that yielded an object reference. */
export interface InterpRefEvent {
  kind: 'ref'
  from: JsFieldTarget
  to: JsLoc | null
}
/** A heap object reclaimed by the per-step mark-and-sweep collector. */
export interface InterpFreeEvent {
  kind: 'free'
  id: number
  reason: 'gc-unreachable'
}
/** One `console.log(...)` line (the text already includes its trailing newline). */
export interface InterpStdoutEvent {
  kind: 'stdout'
  text: string
}
export type InterpEvent
  = | InterpAllocEvent | InterpWriteEvent | InterpRefEvent
    | InterpFreeEvent | InterpStdoutEvent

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
  /** Call stack; `frames[0]` is always the global frame (frameId 0). */
  frames: JsFrame[]
  /** The outermost global scope (=== frames[0].scopes[0]); top-level bindings. */
  globals: JsScope
  heap: JsHeap
  /** Node the interpreter is paused at — drives editor highlight (Task 6). */
  currentNode?: SyntaxNode
  /** Completed statement, including operands evaluated before a call. */
  statementAccesses: JsAccess[]
  /** Reads made since the last yield, including any suspended caller. */
  stepReads: JsFieldTarget[]
  /** Accumulated console.log output. */
  stdout: string
  /** True once the program's top-level generator has run to completion. */
  halted: boolean
  /** Monotonic count of generator steps taken. */
  stepCount: number
  /** Next frame id to hand out (monotonic; global frame took 0). */
  nextFrameId: number
  nextScopeId: number
  /**
   * The CURRENT step's event batch. `step()` clears it (in place) before
   * running the statement, evaluation appends alloc/write/ref/stdout in
   * occurrence order, then GC appends `free` events — so after `step()`
   * returns this holds exactly one step's events in emit order. Task 6's
   * adapter reads it as a per-step batch and re-emits 1:1.
   */
  events: InterpEvent[]
  /** Append one event to the current batch (used by evaluate / heap / gc). */
  emit: (event: InterpEvent) => void
  /**
   * Expressions can suspend while evaluating an argument, literal or operand.
   * Keep their intermediate values reachable until the generator resumes.
   * A returned value lives on the returning frame during its pause.
   */
  pendingRoots: JsValue[][]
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
    public kind: 'parse' | 'runtime' | 'unsupported' | 'type' | 'reference' = 'runtime',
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
 * construct (e.g. "arrow function", "destructuring pattern", "== operator") so the
 * user learns exactly what was rejected — not a bare node type.
 */
export class JsUnsupportedError extends JsInterpreterError {
  constructor(construct: string, node?: SyntaxNode) {
    super(`Unsupported: ${construct}`, node, 'unsupported')
    this.name = 'JsUnsupportedError'
  }
}
