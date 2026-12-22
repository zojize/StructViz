// src/composables/gridInlining.ts
//
// Grid-inlining policy (design: grid-layout feature, Task 8) — the VIEW-side
// decision of which single-referrer root cards a grid card should swallow and
// render inline, in place of drawing a separate card + arrow. Pure and
// mount-free: it reads only the values-lens ValueNode shape plus a referrerCount
// oracle, so it is unit-testable without rendering anything.
//
// The values lens and its "pointers are edges, never children" invariant are
// UNTOUCHED — this module never mutates a node, only classifies it. A grid root
// (an `array` node whose producer stamped `layout.kind === 'grid'`) has its
// element pointer leaves examined: an eligible leaf's target root is recorded to
// be drawn inline where the leaf sits (a grid cell / row), and the target's
// place-card is marked for suppression.
//
// CORRECTNESS INVARIANT (why suppressing a card can't orphan an arrow): a root
// is only inlined when it has exactly ONE referrer (so no OTHER card holds an
// edge to it) and its inlined subtree emits no outward non-null pointer edge
// except cell refs that are themselves inlined (so their targets vanish too).
// Hence every arrow that DataStructureView drops for a suppressed card is
// exactly one whose visual endpoint was replaced by the inline rendering.
import type { ValueNode } from '../language-support/contract/values'

export interface GridInlining {
  /** Root cards swallowed into a grid card — filter these out of placement. */
  inlinedRootKeys: ReadonlySet<string>
  /** Pointer-leaf loc.key → the target root to render inline in its place. */
  inlineTargets: ReadonlyMap<string, ValueNode>
}

/**
 * Max inline nesting for a NESTED grid: it may inline rows (depth 1) and their
 * cells (depth 2); a cell's own outward refs (depth 3) are never inlined. A
 * FLAT grid (explicit `cols`) inlines only depth 1 — its elements ARE the cells
 * and DSValue renders a flat cell's target with a single un-nested pass, so a
 * depth-2 target would be suppressed without an inline home (rule-6 orphan).
 */
const NESTED_MAX_DEPTH = 2
const FLAT_MAX_DEPTH = 1

/**
 * Per-grid ceiling on inlined roots; beyond it the remaining elements fall back
 * to ordinary link + card rendering. Guards against a 10k-element array
 * swallowing the whole heap into one card.
 */
const INLINE_CAP = 200

/** A live outward edge: a non-null pointer leaf with a resolvable target root. */
function outwardTarget(n: ValueNode): ValueNode | null {
  if (n.kind !== 'pointer')
    return null
  const p = n.pointer
  if (!p || p.isNull)
    return null
  return p.targetRoot ?? null
}

export function computeGridInlining(
  roots: readonly ValueNode[],
  referrerCount: (target: ValueNode) => number,
): GridInlining {
  const inlinedRootKeys = new Set<string>()
  const inlineTargets = new Map<string, ValueNode>()

  /**
   * Try to fully inline pointer leaf `e`'s target at nesting `depth`. Returns
   * the {leaf-key → target-root} map for the target AND every nested cell it
   * transitively inlines, or null if `e` (or anything it would drag in) is
   * ineligible. Pure — records nothing; the caller commits on success so a
   * partially-eligible subtree never leaks half its mappings.
   */
  function tryInline(e: ValueNode, depth: number, maxDepth: number): Map<string, ValueNode> | null {
    const target = outwardTarget(e)
    if (!target)
      return null // null / dangling / not a pointer
    if (referrerCount(target) !== 1)
      return null // aliased — another card also references it
    if (target.layout !== undefined)
      return null // no grid-in-grid

    const acc = new Map<string, ValueNode>([[e.loc.key, target]])

    // Every outward non-null pointer leaf inside the inlined subtree must be
    // accounted for, else its dropped arrow would orphan. The ONLY exemption is
    // a DIRECT-child cell ref that is itself inlinable within the depth budget;
    // a pointer nested deeper (e.g. inside a contained struct cell) has no
    // exemption and voids the target.
    const directCells = new Set(target.children())
    for (const d of target.descendants()) {
      if (outwardTarget(d) === null)
        continue // scalar, null slot, or containment aggregate — fine
      if (!directCells.has(d) || depth + 1 > maxDepth)
        return null
      const sub = tryInline(d, depth + 1, maxDepth)
      if (!sub)
        return null
      for (const [k, v] of sub)
        acc.set(k, v)
    }
    return acc
  }

  for (const root of roots) {
    if (root.kind !== 'array' || root.layout?.kind !== 'grid')
      continue
    const maxDepth = root.layout.cols != null ? FLAT_MAX_DEPTH : NESTED_MAX_DEPTH
    let count = 0
    for (const elem of root.children()) {
      if (count >= INLINE_CAP)
        break
      const candidate = tryInline(elem, 1, maxDepth)
      if (!candidate)
        continue // ineligible element renders as usual (fallback)
      if (count + candidate.size > INLINE_CAP)
        break // whole bundle won't fit under the cap — stop adding
      for (const [k, v] of candidate) {
        inlineTargets.set(k, v)
        inlinedRootKeys.add(v.loc.key)
      }
      count += candidate.size
    }
  }

  return { inlinedRootKeys, inlineTargets }
}
