import type { JsContext } from './types'
import { isRef } from './types'

/**
 * Trace live bindings, explicit return values and partially evaluated expressions
 * at each yield. Unreachable cycles are swept together. The interpreter emits a
 * free event for each returned ID before ending the step.
 */
export function collectGarbage(context: JsContext): number[] {
  const heap = context.heap
  const marked = new Set<number>()
  const worklist: number[] = []

  function reach(id: number): void {
    if (!marked.has(id)) {
      marked.add(id)
      worklist.push(id)
    }
  }

  for (const frame of context.frames) {
    if (frame.returnValue !== undefined && isRef(frame.returnValue))
      reach(frame.returnValue.ref)
    for (const scope of frame.scopes) {
      for (const binding of scope.values()) {
        if (isRef(binding.value))
          reach(binding.value.ref)
      }
    }
  }

  // Also seed from in-flight roots: values that are evaluated but not yet held
  // by any binding or reachable object — airborne on the JS/generator stack
  // across the yield we are collecting at (accumulated call
  // arguments, literals under construction, a binary LHS). Without these a
  // fresh object would be swept before the caller could bind it.
  for (const holder of context.pendingRoots) {
    for (const value of holder) {
      if (isRef(value))
        reach(value.ref)
    }
  }

  // Trace: follow refs held in each reached object's props (object properties
  // + array elements both live in `props`), transitively.
  while (worklist.length > 0) {
    const obj = heap.get(worklist.pop()!)
    if (!obj)
      continue
    for (const value of obj.props.values()) {
      if (isRef(value))
        reach(value.ref)
    }
  }

  // Sweep: delete every heap object the trace did not reach. Collect ids first
  // (ascending — Map preserves insertion order and ids are monotonic) so we
  // don't mutate the map while iterating it.
  const collected: number[] = []
  for (const id of heap.objects.keys()) {
    if (!marked.has(id))
      collected.push(id)
  }
  for (const id of collected)
    heap.objects.delete(id)
  return collected
}
