import type { Ref } from 'vue'
import type { usePlacementEngine } from './usePlacementEngine'
import type { FieldDirection } from '~/composables/interpreter/types'
import type { PointerEdge, TreeInfo } from '~/composables/usePointerGraph'

interface PointerGraphLike {
  nodes: Map<number, { structName: string }>
  trees: TreeInfo[]
}

/** Per-struct visual overrides the placement engine consults. */
interface StructPlacementMeta {
  /** Custom gap (px) between this parent struct and its tree children. */
  arrowSize?: number
}

interface UseTreePlacementOptions {
  placement: ReturnType<typeof usePlacementEngine>
  pointerGraph: Readonly<Ref<PointerGraphLike>>
  /** Map a memory address to its placement key (e.g. `item-${address}`). */
  addressToKey: (address: number) => string | undefined
  /** Per-struct visual overrides keyed by struct name. */
  structMeta?: Record<string, StructPlacementMeta>
}

interface PlacementItem {
  /** Memory address — used as identity for the item and to look up pointer targets. */
  address: number
  /** Placement engine key (e.g. `item-${address}`). */
  key: string
  /** True if the item is a pointer card (handled in the second placement pass). */
  isPointer: boolean
}

interface RelayoutOptions<T extends PlacementItem> {
  contentEl: HTMLElement | null
  items: T[]
  /** Resolve a pointer item's target placement key, or undefined when null/dead. */
  pointerTargetKey: (item: T) => string | undefined
  /**
   * Resolve a pointer item's target memory address, or null when null/dead.
   *  Used by topo-sort to order pointer chains so targets land first.
   */
  pointerTargetAddress: (item: T) => number | null
  /** Px improvement required before relocating an already-placed pointer card. */
  relocationHysteresis?: number
}

/**
 * Tree-aware placement orchestration for the data structure canvas. Owns:
 *
 * - Tree-structure change detection (parent/sibling diffs across renders).
 * - Tree placement: roots via placeNew, children via placeRelative with
 *   leaf-count-aware Y-extents and direction grouping.
 * - Standalone placement: non-pointer items first, then pointer cards
 *   topo-sorted and probed near their targets (with optional gutter slot
 *   between target and its tree parent).
 *
 * The composable is generic over the item shape (only requires `address`,
 * `key`, `isPointer`) so callers can pass their own item type.
 */
export function useTreePlacement(opts: UseTreePlacementOptions) {
  const { placement, pointerGraph, addressToKey, structMeta } = opts

  /**
   * Track tree structure for change detection:
   *  - childKey → parentKey
   *  - parentKey → Set<childKey> (sibling groups)
   *  When a node's parent changes OR its sibling group changes, all affected
   *  siblings are invalidated so placeRelative recalculates them as a group.
   */
  const prevChildToParent = new Map<string, string | null>()
  const prevParentToChildren = new Map<string, Set<string>>()

  function buildTreeMaps(graph: PointerGraphLike) {
    const childToParent = new Map<string, string | null>()
    const parentToChildren = new Map<string, Set<string>>()

    for (const tree of graph.trees) {
      const rootKey = addressToKey(tree.rootAddress)
      if (rootKey)
        childToParent.set(rootKey, null)
      for (const edge of tree.edges) {
        const childKey = addressToKey(edge.toAddress)
        const parentKey = addressToKey(edge.fromAddress)
        if (childKey && parentKey) {
          childToParent.set(childKey, parentKey)
          if (!parentToChildren.has(parentKey))
            parentToChildren.set(parentKey, new Set())
          parentToChildren.get(parentKey)!.add(childKey)
        }
      }
    }
    return { childToParent, parentToChildren }
  }

  function invalidateStaleTreePositions(
    newChildToParent: Map<string, string | null>,
    newParentToChildren: Map<string, Set<string>>,
  ) {
    const toInvalidate = new Set<string>()

    for (const [key, newParent] of newChildToParent) {
      const oldParent = prevChildToParent.get(key)
      if (oldParent === undefined || oldParent !== newParent)
        toInvalidate.add(key)
    }

    for (const [parentKey, newChildren] of newParentToChildren) {
      const oldChildren = prevParentToChildren.get(parentKey)
      let childrenChanged = !oldChildren || oldChildren.size !== newChildren.size
      if (!childrenChanged) {
        for (const k of newChildren) {
          if (!oldChildren!.has(k)) {
            childrenChanged = true
            break
          }
        }
      }
      if (childrenChanged) {
        for (const childKey of newChildren)
          toInvalidate.add(childKey)
        if (oldChildren) {
          for (const childKey of oldChildren)
            toInvalidate.add(childKey)
        }
      }
    }

    // Recursively invalidate descendants — when a parent is re-placed, all its
    // children need recalculation relative to the parent's new position.
    const expanded = new Set(toInvalidate)
    const queue = [...toInvalidate]
    while (queue.length > 0) {
      const key = queue.shift()!
      const children = newParentToChildren.get(key)
      if (children) {
        for (const child of children) {
          if (!expanded.has(child)) {
            expanded.add(child)
            queue.push(child)
          }
        }
      }
    }

    for (const key of expanded)
      placement.remove(key)

    prevChildToParent.clear()
    for (const [k, v] of newChildToParent)
      prevChildToParent.set(k, v)
    prevParentToChildren.clear()
    for (const [k, v] of newParentToChildren)
      prevParentToChildren.set(k, new Set(v))
  }

  function placeTreeChildren(
    parentAddress: number,
    parentKey: string,
    edgesByParent: Map<number, PointerEdge[]>,
    measured: Map<string, { w: number, h: number }>,
    placedKeys: Set<string>,
  ) {
    const parentNode = pointerGraph.value.nodes.get(parentAddress)
    if (!parentNode)
      return

    const childEdges = edgesByParent.get(parentAddress)
    if (!childEdges || childEdges.length === 0)
      return

    interface ChildInfo { key: string, address: number, h: number, direction: FieldDirection }
    const children: ChildInfo[] = []
    // left/prev edges can point back to the parent — must not recurse into
    // already-placed nodes.
    for (const edge of childEdges) {
      const childKey = addressToKey(edge.toAddress)
      if (!childKey || !measured.has(childKey) || placedKeys.has(childKey))
        continue
      children.push({ key: childKey, address: edge.toAddress, h: measured.get(childKey)!.h, direction: edge.direction })
    }

    if (children.length === 0)
      return

    const rightChildren = children.filter(c => c.direction === 'right')
    const leftChildren = children.filter(c => c.direction === 'left')
    const dynamicChildren = children.filter(c => c.direction === 'dynamic')

    const arrowSizeOverride = structMeta?.[parentNode.structName]?.arrowSize

    // Subtree leaf count — used in place of the physical card height so each
    // branch reserves Y-space proportional to its descendants. Without this,
    // deep branches' leaves land at the same Y as shallow branches' in
    // different subtrees. Forward edges only so back-links / cycle edges
    // don't cause infinite recursion; visit guard as belt-and-suspenders.
    const leafCache = new Map<number, number>()
    const leafVisiting = new Set<number>()
    function leafCount(addr: number): number {
      const cached = leafCache.get(addr)
      if (cached !== undefined)
        return cached
      if (leafVisiting.has(addr))
        return 1
      leafVisiting.add(addr)
      const edges = edgesByParent.get(addr) ?? []
      const forward = edges.filter(e => e.direction !== 'left')
      const count = forward.length === 0
        ? 1
        : forward.reduce((s, e) => s + leafCount(e.toAddress), 0)
      leafVisiting.delete(addr)
      leafCache.set(addr, count)
      return count
    }
    let maxH = 0
    for (const [, s] of measured) maxH = Math.max(maxH, s.h)
    const rowPitch = (maxH || 88) + 16

    function placeGroup(group: ChildInfo[], dir: 'right' | 'left') {
      // Pass subtree extents as sibling heights so placeRelative's centering
      // reserves enough room for each branch's descendants.
      const extents = group.map(c => Math.max(c.h, leafCount(c.address) * rowPitch - 16))
      for (let i = 0; i < group.length; i++) {
        const child = group[i]
        const size = measured.get(child.key)!
        placement.placeRelative(child.key, parentKey, size.w, size.h, i, extents, dir, arrowSizeOverride)
        placedKeys.add(child.key)
        placeTreeChildren(child.address, child.key, edgesByParent, measured, placedKeys)
      }
    }

    placeGroup(rightChildren, 'right')
    placeGroup(leftChildren, 'left')

    for (const child of dynamicChildren) {
      const size = measured.get(child.key)!
      placement.placeNew(child.key, size.w, size.h)
      placedKeys.add(child.key)
      placeTreeChildren(child.address, child.key, edgesByParent, measured, placedKeys)
    }
  }

  /**
   * When the target is a tree child, find the gutter slot between its parent
   *  and itself (if wide enough). Pointer cards prefer landing in the visual
   *  gap between two structurally connected nodes over a side slot.
   */
  function gutterSlot(targetKey: string, ownSize: { w: number, h: number }): Array<{ x: number, y: number }> {
    const tPos = placement.getPosition(targetKey)
    const tSize = placement.getSize(targetKey)
    if (!tPos || !tSize)
      return []
    const margin = 8
    for (const tree of pointerGraph.value.trees) {
      for (const edge of tree.edges) {
        if (addressToKey(edge.toAddress) !== targetKey)
          continue
        const pKey = addressToKey(edge.fromAddress)
        if (!pKey)
          return []
        const pPos = placement.getPosition(pKey)
        const pSize = placement.getSize(pKey)
        if (!pPos || !pSize)
          return []
        const tCy = tPos.y + tSize.h / 2
        if (pPos.x + pSize.w <= tPos.x) {
          const l = pPos.x + pSize.w + margin
          const r = tPos.x - margin
          if (r - l >= ownSize.w)
            return [{ x: (l + r) / 2 - ownSize.w / 2, y: tCy - ownSize.h / 2 }]
        }
        else if (pPos.x >= tPos.x + tSize.w) {
          const l = tPos.x + tSize.w + margin
          const r = pPos.x - margin
          if (r - l >= ownSize.w)
            return [{ x: (l + r) / 2 - ownSize.w / 2, y: tCy - ownSize.h / 2 }]
        }
        return []
      }
    }
    return []
  }

  /**
   * DFS-based topological sort: targets come before pointers that reference
   *  them. Cycles fall through in original order so we always place every
   *  item exactly once.
   */
  function topoSortPointers<T extends PlacementItem>(
    items: T[],
    pointerTargetAddress: (item: T) => number | null,
  ): T[] {
    const byAddr = new Map(items.map(i => [i.address, i]))
    const visited = new Set<number>()
    const onPath = new Set<number>()
    const sorted: T[] = []
    function visit(item: T) {
      if (visited.has(item.address) || onPath.has(item.address))
        return
      onPath.add(item.address)
      const tgt = pointerTargetAddress(item)
      if (tgt !== null) {
        const depItem = byAddr.get(tgt)
        if (depItem)
          visit(depItem)
      }
      onPath.delete(item.address)
      visited.add(item.address)
      sorted.push(item)
    }
    for (const item of items) visit(item)
    return sorted
  }

  /**
   * Measure DOM, place tree-structured items relative to their roots, then
   *  place standalone items (non-pointers first, then pointer cards near
   *  their targets). Returns the queried elements for caller reuse (e.g.
   *  enter/leave animations).
   */
  function relayout<T extends PlacementItem>(o: RelayoutOptions<T>): NodeListOf<HTMLElement> | null {
    if (!o.contentEl)
      return null
    const els = o.contentEl.querySelectorAll<HTMLElement>('[data-place-key]')
    const measured = new Map<string, { w: number, h: number }>()
    for (const el of els) {
      const key = el.dataset.placeKey!
      const w = el.offsetWidth
      const h = el.offsetHeight
      placement.setSize(key, w, h)
      measured.set(key, { w, h })
    }

    const graph = pointerGraph.value
    const { childToParent, parentToChildren } = buildTreeMaps(graph)
    invalidateStaleTreePositions(childToParent, parentToChildren)

    const treePlacedKeys = new Set<string>()
    for (const tree of graph.trees) {
      const rootKey = addressToKey(tree.rootAddress)
      if (!rootKey || !measured.has(rootKey))
        continue

      // Build adjacency map once per tree (O(edges) instead of O(nodes × edges)).
      const edgesByParent = new Map<number, PointerEdge[]>()
      for (const edge of tree.edges) {
        let list = edgesByParent.get(edge.fromAddress)
        if (!list) {
          list = []
          edgesByParent.set(edge.fromAddress, list)
        }
        list.push(edge)
      }

      const rootSize = measured.get(rootKey)!
      placement.placeNew(rootKey, rootSize.w, rootSize.h)
      treePlacedKeys.add(rootKey)

      placeTreeChildren(tree.rootAddress, rootKey, edgesByParent, measured, treePlacedKeys)
    }

    // Evict non-tree items whose positions now overlap with tree items —
    // happens when a new tree edge forms and placeRelative puts a child where
    // a standalone item was already sitting from a prior render.
    if (treePlacedKeys.size > 0)
      placement.evictOverlapping(treePlacedKeys)

    // Place non-pointer standalone items first so pointer cards can see their
    // targets' positions when probing near-target slots.
    const pointerItems: T[] = []
    for (const item of o.items) {
      if (treePlacedKeys.has(item.key))
        continue
      const size = measured.get(item.key)
      if (!size)
        continue
      if (item.isPointer) {
        pointerItems.push(item)
        continue
      }
      placement.placeNew(item.key, size.w, size.h)
    }

    const hysteresis = o.relocationHysteresis ?? 40
    const sortedPointers = topoSortPointers(pointerItems, o.pointerTargetAddress)
    for (const item of sortedPointers) {
      const size = measured.get(item.key)
      if (!size)
        continue
      const targetKey = o.pointerTargetKey(item)
      if (placement.getPosition(item.key)) {
        // Already placed — relocate closer to target only if the improvement
        // exceeds the hysteresis threshold (prevents thrashing).
        if (targetKey) {
          placement.tryRelocateNearer(item.key, size.w, size.h, {
            targetKey,
            extraSlots: gutterSlot(targetKey, size),
            hysteresis,
          })
        }
        continue
      }
      let placed = false
      if (targetKey) {
        const tSize = placement.getSize(targetKey)
        // Distance cap: ~2× the bigger card dimension. Past that the
        // "near target" heuristic breaks down and free-slot placement looks
        // cleaner in crowded graphs.
        const maxDist = tSize ? 2 * Math.max(tSize.w, tSize.h, size.w, size.h) : 0
        placed = placement.placeNearTarget(item.key, size.w, size.h, {
          targetKey,
          extraSlots: gutterSlot(targetKey, size),
          maxDist,
        })
      }
      if (!placed)
        placement.placeNew(item.key, size.w, size.h)
    }

    const activeKeys = new Set<string>()
    for (const el of els)
      activeKeys.add(el.dataset.placeKey!)
    placement.retainOnly(activeKeys)

    return els
  }

  function clearTreeState() {
    prevChildToParent.clear()
    prevParentToChildren.clear()
  }

  return { relayout, clearTreeState }
}
