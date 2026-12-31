import type { Node as SyntaxNode } from 'web-tree-sitter'
import type { JsContext, JsHeap, JsHeapObject, JsValue } from './types'
import { readProperty } from './access'
import { arrayIndices, arrayLength, getProp } from './heap'
import { isJsUndefined, isRef, JsInterpreterError } from './types'

// ── Truthiness ────────────────────────────────────────────────────
export function isTruthy(v: JsValue): boolean {
  if (v === null)
    return false
  if (isJsUndefined(v))
    return false
  if (isRef(v))
    return true // objects and arrays are always truthy
  switch (typeof v) {
    case 'number':
      return v !== 0 && !Number.isNaN(v)
    case 'string':
      return v.length > 0
    case 'boolean':
      return v
  }
  return false
}

// ── Coercion ──────────────────────────────────────────────────────
// Native undefined is safe for the duration of an operator. The interpreter
// keeps its sentinel everywhere else to distinguish it from a missing value.
function toPrimitive(v: JsValue, context: JsContext, node: SyntaxNode, hint: 'number' | 'string' = 'number', seen?: Set<number>) {
  if (isJsUndefined(v))
    return undefined
  if (!isRef(v))
    return v

  const obj = context.heap.get(v.ref)!
  // Own properties in this subset are data, never callable methods. Keys
  // and joined elements try toString first. Operators try valueOf first.
  if (hint === 'number' && obj.props.has('valueOf'))
    readProperty(context, node, obj, 'valueOf')
  if (obj.props.has('toString')) {
    readProperty(context, node, obj, 'toString')
    if (hint === 'string' && obj.props.has('valueOf'))
      readProperty(context, node, obj, 'valueOf')
    throw new JsInterpreterError('Cannot convert object to primitive value', node, 'type')
  }
  if (obj.kind !== 'array')
    return '[object Object]'
  if (obj.props.has('join')) {
    readProperty(context, node, obj, 'join')
    return '[object Array]'
  }
  return joinArray(obj, context, node, seen)
}

export function jsToNumber(v: JsValue, context: JsContext, node: SyntaxNode): number {
  return Number(toPrimitive(v, context, node))
}

export function jsToString(v: JsValue, context: JsContext, node: SyntaxNode, seen?: Set<number>): string {
  return String(toPrimitive(v, context, node, 'string', seen))
}

function joinArray(obj: JsHeapObject, context: JsContext, node: SyntaxNode, seen = new Set<number>()): string {
  // Only the ancestor chain is cyclic. A shared child can be joined again.
  if (seen.has(obj.id))
    return ''
  seen.add(obj.id)
  const n = Number(readProperty(context, node, obj, 'length'))
  // Generate sparse runs without visiting or materializing holes.
  if (n > 1_000_000)
    throw new JsInterpreterError('Array too long to convert to a string', node)
  const parts: string[] = []
  let cursor = 0
  for (const index of arrayIndices(obj)) {
    const el = readProperty(context, node, obj, String(index))
    if (el === null || isJsUndefined(el))
      continue
    parts.push(','.repeat(index - cursor), jsToString(el, context, node, seen))
    cursor = index
  }
  if (n > 0)
    parts.push(','.repeat(n - 1 - cursor))
  seen.delete(obj.id)
  return parts.join('')
}

// ── Strict equality (=== / !==) ───────────────────────────────────
function strictEquals(a: JsValue, b: JsValue): boolean {
  if (isRef(a) && isRef(b))
    return a.ref === b.ref
  if (isRef(a) || isRef(b))
    return false
  if (isJsUndefined(a) && isJsUndefined(b))
    return true
  if (isJsUndefined(a) || isJsUndefined(b))
    return false
  // Both are number | string | boolean | null — native === is exactly right
  // here: null===null true, cross-type (1 === "1") false, NaN===NaN false.
  return a === b
}

// ── Binary / unary operators ──────────────────────────────────────
//
// Handles the subset's arithmetic (+ - * / %), comparison (< <= > >=), and
// strict equality (=== !==). Short-circuit && / || and the rejected == / != /
// bitwise operators are handled in evaluate.ts, never here.
export function applyBinary(op: string, a: JsValue, b: JsValue, context: JsContext, node: SyntaxNode): JsValue {
  if (op === '===' || op === '!==')
    return op === '===' ? strictEquals(a, b) : !strictEquals(a, b)

  const left = toPrimitive(a, context, node.childForFieldName('left')!)
  const right = toPrimitive(b, context, node.childForFieldName('right')!)
  switch (op) {
    case '+':
      if (typeof left === 'string' || typeof right === 'string')
        return String(left) + String(right)
      return Number(left) + Number(right)
    case '-':
      return Number(left) - Number(right)
    case '*':
      return Number(left) * Number(right)
    case '/':
      return Number(left) / Number(right)
    case '%':
      return Number(left) % Number(right)
  }

  // Relational operators compare two strings lexicographically.
  const bothStrings = typeof left === 'string' && typeof right === 'string'
  const x = bothStrings ? left : Number(left)
  const y = bothStrings ? right : Number(right)
  switch (op) {
    case '<': return x < y
    case '<=': return x <= y
    case '>': return x > y
    case '>=': return x >= y
    default: throw new Error(`applyBinary: unexpected operator ${op}`)
  }
}

export function applyUnary(op: string, v: JsValue, context: JsContext, node: SyntaxNode): JsValue {
  switch (op) {
    case '-':
      return -jsToNumber(v, context, node)
    case '+':
      return jsToNumber(v, context, node)
    case '!':
      return !isTruthy(v)
    default:
      throw new Error(`applyUnary: unexpected operator ${op}`)
  }
}

// ── console.log stringification (Node-lite) ───────────────────────
//
// Top-level string args print unquoted (`console.log("hi")` → `hi`); objects
// expand ONE level as `{a: 1, b: 'hi'}` (nested strings single-quoted, nested
// refs shown as `#id` — identity, not a recursive dump); arrays as `[1, 2, 3]`.
export function formatLogArgs(values: JsValue[], heap: JsHeap): string {
  return values.map(v => formatArg(v, heap)).join(' ')
}

function formatArg(v: JsValue, heap: JsHeap): string {
  if (typeof v === 'string')
    return v // top-level string prints raw (unquoted), Node-style
  if (isRef(v))
    return expandRef(v.ref, heap)
  return formatScalar(v)
}

function expandRef(id: number, heap: JsHeap): string {
  const obj = heap.get(id)
  if (!obj)
    return `#${id}`
  if (obj.kind === 'array') {
    const n = arrayLength(obj)
    const parts: string[] = []
    let next = 0
    function gaps(end: number) {
      const count = end - next
      if (count > 0)
        parts.push(`<${count} empty ${count === 1 ? 'slot' : 'slots'}>`)
    }
    for (const index of arrayIndices(obj)) {
      gaps(index)
      parts.push(formatProp(getProp(obj, String(index))))
      next = index + 1
    }
    gaps(n)
    return `[${parts.join(', ')}]`
  }
  const parts: string[] = []
  for (const [k, val] of obj.props)
    parts.push(`${k}: ${formatProp(val)}`)
  return `{${parts.join(', ')}}`
}

/** One level down: strings single-quoted, refs shown as `#id` (no recursion). */
function formatProp(v: JsValue): string {
  if (typeof v === 'string')
    return `'${v}'`
  if (isRef(v))
    return `#${v.ref}`
  return formatScalar(v)
}

function formatScalar(v: JsValue): string {
  if (v === null)
    return 'null'
  if (isJsUndefined(v))
    return 'undefined'
  return String(v)
}
