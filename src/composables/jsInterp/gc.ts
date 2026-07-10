import type { JsContext } from './types'
import { isRef } from './types'

/**
 * Mark-and-sweep garbage collector, run once per COMPLETED statement step
 * (wired at the `step()` boundary in index.ts). It is a genuine TRACING
 * collector, not refcounting: reachability is computed from the roots
 * outward, so an unreachable CYCLE (two objects referencing each other but
 * nothing else) is collected — the property a refcount collector cannot get
 * without a separate cycle detector.
 *
 * Roots = every binding in every scope of every live call frame, INCLUDING
 * the global frame. (There is no separate "operand stack" to scan: the GC
 * only runs at a statement boundary, where the expression evaluator has fully
 * unwound, so every value still in play is reachable from some binding or
 * from another reachable object's props. Temporaries created mid-statement
 * are therefore never collectable — by construction, not by luck.)
 *
 * Returns the ids swept this step (ascending). index.ts turns each into a
 * `free` event with reason 'gc-unreachable'. Never throws.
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

  // Seed the worklist from all roots: every binding value that is a ref, in
  // every scope of every frame (globals are frames[0]).
  for (const frame of context.frames) {
    for (const scope of frame.scopes) {
      for (const binding of scope.values()) {
        if (isRef(binding.value))
          reach(binding.value.ref)
      }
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
