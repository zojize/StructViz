import type { JsHeap, JsValue } from './types'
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
/** ToNumber, JS semantics. Refs (objects/arrays) → NaN. */
export function jsToNumber(v: JsValue): number {
  if (v === null)
    return 0
  if (isJsUndefined(v))
    return Number.NaN
  if (isRef(v))
    return Number.NaN
  switch (typeof v) {
    case 'number':
      return v
    case 'boolean':
      return v ? 1 : 0
    case 'string':
      return v.trim() === '' ? 0 : Number(v)
  }
  return Number.NaN
}

/**
 * ToString for the `+` concat path and coercion. Refs stringify shallowly:
 * arrays join their elements with ',', objects → "[object Object]" (matching
 * JS's default object ToPrimitive). We do NOT emulate object→string ToPrimitive
 * in `obj + number` (that stays numeric → NaN); only an actual string operand
 * triggers concatenation (see applyBinary).
 */
export function jsToString(v: JsValue, heap: JsHeap, seen: Set<number> = new Set()): string {
  if (v === null)
    return 'null'
  if (isJsUndefined(v))
    return 'undefined'
  if (isRef(v)) {
    const obj = heap.get(v.ref)
    if (obj?.kind === 'array') {
      // Cycle guard: a self-referential array (`a.push(a)`) would otherwise
      // recurse forever. `seen` tracks the ancestor chain (add on enter,
      // remove on exit, so shared-but-acyclic elements still stringify); a
      // repeat visit renders as '' — exactly what real JS Array.join does for
      // a circular element. Keeps every stringification bounded.
      if (seen.has(v.ref))
        return ''
      seen.add(v.ref)
      const n = arrayLength(obj)
      // String coercion requires one comma per gap. Limit the resulting
      // string and generate sparse runs without materializing the holes.
      if (n > 1_000_000)
        throw new JsInterpreterError('Array too long to convert to a string')
      const parts: string[] = []
      let cursor = 0
      for (const index of arrayIndices(obj)) {
        const el = obj.props.get(String(index))!
        if (el === null || isJsUndefined(el))
          continue
        parts.push(','.repeat(index - cursor), jsToString(el, heap, seen))
        cursor = index
      }
      if (n > 0)
        parts.push(','.repeat(n - 1 - cursor))
      seen.delete(v.ref)
      return parts.join('')
    }
    return '[object Object]'
  }
  return String(v)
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
export function applyBinary(op: string, a: JsValue, b: JsValue, heap: JsHeap): JsValue {
  switch (op) {
    case '+':
      // Concat iff at least one operand is a string primitive; otherwise add.
      if (typeof a === 'string' || typeof b === 'string')
        return jsToString(a, heap) + jsToString(b, heap)
      return jsToNumber(a) + jsToNumber(b)
    case '-':
      return jsToNumber(a) - jsToNumber(b)
    case '*':
      return jsToNumber(a) * jsToNumber(b)
    case '/':
      return jsToNumber(a) / jsToNumber(b)
    case '%':
      return jsToNumber(a) % jsToNumber(b)
    case '<':
    case '<=':
    case '>':
    case '>=':
      return compare(op, a, b)
    case '===':
      return strictEquals(a, b)
    case '!==':
      return !strictEquals(a, b)
    default:
      // evaluate.ts guards the unsupported operators before reaching here.
      throw new Error(`applyBinary: unexpected operator ${op}`)
  }
}

function compare(op: string, a: JsValue, b: JsValue): boolean {
  // Relational: string↔string is lexicographic, everything else numeric
  // (JS's abstract relational comparison, simplified for the subset).
  const bothStrings = typeof a === 'string' && typeof b === 'string'
  const x: number | string = bothStrings ? (a as string) : jsToNumber(a)
  const y: number | string = bothStrings ? (b as string) : jsToNumber(b)
  switch (op) {
    case '<': return x < y
    case '<=': return x <= y
    case '>': return x > y
    case '>=': return x >= y
  }
  return false
}

export function applyUnary(op: string, v: JsValue): JsValue {
  switch (op) {
    case '-':
      return -jsToNumber(v)
    case '+':
      return jsToNumber(v)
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
