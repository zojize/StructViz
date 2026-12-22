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
 * Roots = every binding in every scope of every live call frame (INCLUDING the
 * global frame), PLUS the in-flight roots in `context.pendingRoots`. The GC
 * runs AT a `yield`, which is not always a fully-unwound statement boundary:
 * the evaluator can be paused with a value already evaluated but not yet stored
 * in a binding or a reachable object — held only on the JS/generator stack (a
 * factory's return value awaiting its completion; accumulated call arguments
 * while a sibling argument's call yields; a literal under construction while a
 * nested call yields; a binary LHS awaiting its RHS). Those airborne values are
 * NOT reachable from any binding, so the evaluator registers them in
 * `pendingRoots` for exactly the span they are airborne; scanning both sources
 * makes "a value in play is never swept" true structurally, not by luck. A
 * temporary that is genuinely dead at the yield (e.g. a discarded `({a:1}).a`
 * receiver, or an `if (makeObj())` condition) is registered nowhere and is
 * correctly collected.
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

  // Also seed from in-flight roots: values that are evaluated but not yet held
  // by any binding or reachable object — airborne on the JS/generator stack
  // across the yield we are collecting at (return values, accumulated call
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
