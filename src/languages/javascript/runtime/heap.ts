import type { InterpEvent, JsHeap, JsHeapObject, JsValue } from './types'
import { heapLoc, isJsUndefined, UNDEFINED } from './types'

/**
 * Create an identity-keyed heap. Objects and arrays are allocated with a
 * monotonic id (never reused, so a stale ref reads as "collected" rather than
 * aliasing a fresh object). `objects` is exposed for the adapter/GC to iterate;
 * everything else goes through the small method surface.
 *
 * `alloc` is the single allocation funnel, so it is also where the neutral
 * `alloc` event is emitted (id / `#id` loc / Object|Array label). The
 * monotonic `nextId` counter lives here and is NEVER decremented — the GC
 * sweep deletes from `objects` but leaves `nextId` untouched, so a collected
 * id is never handed out again.
 */
export function createHeap(emit: (event: InterpEvent) => void): JsHeap {
  const objects = new Map<number, JsHeapObject>()
  let nextId = 1

  return {
    objects,
    get: id => objects.get(id),
    alloc(kind) {
      const id = nextId++
      const obj: JsHeapObject = { id, kind, props: new Map() }
      if (kind === 'array')
        obj.props.set('length', 0)
      objects.set(id, obj)
      emit({ kind: 'alloc', id, loc: heapLoc(id), label: kind === 'array' ? 'Array' : 'Object' })
      return obj
    },
  }
}

// ── Array helpers ─────────────────────────────────────────────────
//
// Arrays are objects with numeric-string keys plus a `length` entry. These
// keep the length in sync the way the real Array methods do.

export function arrayLength(arr: JsHeapObject): number {
  const len = arr.props.get('length')
  return typeof len === 'number' ? len : 0
}

/** Canonical array indices exclude named properties such as "01" and "4294967295". */
export function arrayIndex(key: string): number | null {
  const index = Number(key)
  return Number.isInteger(index) && index >= 0 && index < 0xFFFFFFFF && String(index) === key ? index : null
}

/** A sparse array can have billions of holes but only a few stored slots. */
export function arrayIndices(arr: JsHeapObject): number[] {
  const indices: number[] = []
  for (const key of arr.props.keys()) {
    const index = arrayIndex(key)
    if (index !== null)
      indices.push(index)
  }
  return indices.sort((a, b) => a - b)
}

/** Resize without creating holes; truncation must release every removed reference. */
export function setArrayLength(arr: JsHeapObject, length: number): void {
  if (length < arrayLength(arr)) {
    for (const key of arr.props.keys()) {
      const index = arrayIndex(key)
      if (index !== null && index >= length)
        arr.props.delete(key)
    }
  }
  arr.props.set('length', length)
}

/** `arr[i] = v`, extending `length` past `i` if needed (JS assignment rule). */
export function setElement(arr: JsHeapObject, index: number, value: JsValue): void {
  arr.props.set(String(index), value)
  if (index >= arrayLength(arr))
    arr.props.set('length', index + 1)
}

/** `arr.push(v)` — append at length, bump length, return the new length. */
export function arrayPush(arr: JsHeapObject, value: JsValue): number {
  const len = arrayLength(arr)
  arr.props.set(String(len), value)
  const next = len + 1
  arr.props.set('length', next)
  return next
}

/** `arr.pop()` — remove and return the last element (undefined when empty). */
export function arrayPop(arr: JsHeapObject): JsValue {
  const len = arrayLength(arr)
  if (len === 0)
    return UNDEFINED
  const lastKey = String(len - 1)
  const value = getProp(arr, lastKey)
  arr.props.delete(lastKey)
  arr.props.set('length', len - 1)
  return value
}

/**
 * Read `obj[key]`. Missing keys read as `undefined` (never an error), matching
 * JS property access. `length` on an array returns its numeric length.
 */
export function getProp(obj: JsHeapObject, key: string): JsValue {
  const v = obj.props.get(key)
  return v === undefined || isJsUndefined(v) ? (v ?? UNDEFINED) : v
}
