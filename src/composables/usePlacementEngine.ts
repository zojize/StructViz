import { readonly, shallowRef } from 'vue'

/**
 * Placement engine for the data structure canvas.
 *
 * Items get absolute {x,y} positions that persist across renders.
 * New items are placed in the first empty space that fits within the
 * visible area, falling back to outside if needed.
 * Container resize never moves existing items.
 *
 * Tree-aware: `placeRelative` places children relative to parents.
 * Conflict resolution: `displaceAndPlace` moves conflicting items.
 * User drag tracking: manually-dragged items are not auto-repositioned.
 */

interface Rect {
  x: number
  y: number
  w: number
  h: number
}

interface PlacementOptions {
  /** Gap between items */
  gap?: number
  /** Extra gap for arrows between tree parent and child */
  arrowGap?: number
  /** Returns the visible container size */
  containerSize?: () => { w: number, h: number } | null
  /** Returns the current pan offset (items placed within the visible viewport) */
  panOffset?: () => { x: number, y: number }
}

export function usePlacementEngine(options: PlacementOptions = {}) {
  const { gap = 12, arrowGap = 60 } = options

  /** The top-left corner of the visible viewport in content coordinates */
  function getViewOrigin(): { x: number, y: number } {
    const pan = options.panOffset?.() ?? { x: 0, y: 0 }
    return { x: -pan.x, y: -pan.y }
  }

  const positions = new Map<string, { x: number, y: number }>()
  const sizes = new Map<string, { w: number, h: number }>()
  const version = shallowRef(0)

  // ---- Basic accessors ----

  function setSize(key: string, w: number, h: number) {
    sizes.set(key, { w, h })
  }

  function getSize(key: string): { w: number, h: number } | undefined {
    return sizes.get(key)
  }

  function getPosition(key: string): { x: number, y: number } | undefined {
    // eslint-disable-next-line ts/no-unused-expressions
    version.value
    return positions.get(key)
  }

  function setPosition(key: string, x: number, y: number) {
    positions.set(key, { x, y })
    version.value++
  }

  // ---- Occupied rectangles ----

  function getOccupiedKeyed(excludeKey?: string): { key: string, rect: Rect }[] {
    const rects: { key: string, rect: Rect }[] = []
    for (const [k, pos] of positions) {
      if (k === excludeKey)
        continue
      const size = sizes.get(k)
      if (size)
        rects.push({ key: k, rect: { x: pos.x, y: pos.y, w: size.w, h: size.h } })
    }
    return rects
  }

  function getOccupied(excludeKey?: string): Rect[] {
    return getOccupiedKeyed(excludeKey).map(item => item.rect)
  }

  // ---- Placement ----

  /**
   * Place a new item in the first available empty space.
   * Returns existing position if already placed.
   */
  function placeNew(key: string, w: number, h: number): { x: number, y: number } {
    const existing = positions.get(key)
    if (existing)
      return existing

    sizes.set(key, { w, h })
    const occupied = getOccupied()
    const container = options.containerSize?.()

    const pos = findEmptySpace(w, h, occupied, container)
    positions.set(key, pos)
    version.value++
    return pos
  }

  /**
   * Place a child item relative to its parent for tree layout.
   * Children are placed to the right or left of the parent with arrow gap.
   * Multiple siblings are centered vertically relative to the parent.
   * TODO: support 'down' and 'up' directions
   */
  function placeRelative(
    key: string,
    parentKey: string,
    w: number,
    h: number,
    childIndex: number,
    siblingHeights: number[],
    direction: 'right' | 'left' | 'down' = 'right',
    gapOverride?: number,
  ): { x: number, y: number } {
    // Already placed (user-dragged or from a prior layout pass) — keep position.
    // Auto-layout calls clear() first, so positions will be empty and this is skipped.
    const existing = positions.get(key)
    if (existing)
      return existing

    const parentPos = positions.get(parentKey)
    const parentSize = sizes.get(parentKey)
    if (!parentPos || !parentSize) {
      return placeNew(key, w, h)
    }

    sizes.set(key, { w, h })

    // Compute ideal X based on direction
    const effectiveGap = gapOverride ?? arrowGap
    const idealX = direction === 'left'
      ? parentPos.x - w - effectiveGap
      : parentPos.x + parentSize.w + effectiveGap

    // Compute Y: center siblings block on parent's vertical center
    const totalHeight = siblingHeights.reduce((sum, sh) => sum + sh, 0) + (siblingHeights.length - 1) * gap
    const parentCenterY = parentPos.y + parentSize.h / 2
    const blockTopY = parentCenterY - totalHeight / 2

    let cumY = blockTopY
    for (let i = 0; i < childIndex; i++)
      cumY += siblingHeights[i] + gap

    const idealY = cumY
    const pos = { x: idealX, y: idealY }

    // Set position first, then displace conflicting items
    positions.set(key, pos)

    const target: Rect = { x: idealX, y: idealY, w, h }
    const displaced: string[] = []
    for (const item of getOccupiedKeyed(key)) {
      if (rectsOverlap(target, item.rect)) {
        positions.delete(item.key)
        displaced.push(item.key)
      }
    }
    if (displaced.length > 0) {
      const container = options.containerSize?.()
      const occupied = getOccupied()
      for (const k of displaced) {
        const s = sizes.get(k)
        if (!s)
          continue
        const newPos = findEmptySpace(s.w, s.h, occupied, container)
        positions.set(k, newPos)
        occupied.push({ x: newPos.x, y: newPos.y, w: s.w, h: s.h })
      }
    }

    version.value++
    return pos
  }

  // ---- Near-target placement ----

  /** Cardinal candidate slots around a target rect: right, left, below, above. */
  function candidatesAroundTarget(
    target: Rect,
    ownW: number,
    ownH: number,
    pointerGap: number,
  ): Array<{ x: number, y: number }> {
    const tCx = target.x + target.w / 2
    const tCy = target.y + target.h / 2
    return [
      { x: target.x + target.w + pointerGap, y: tCy - ownH / 2 },
      { x: target.x - ownW - pointerGap, y: tCy - ownH / 2 },
      { x: tCx - ownW / 2, y: target.y + target.h + pointerGap },
      { x: tCx - ownW / 2, y: target.y - ownH - pointerGap },
    ]
  }

  /** Distance from the candidate slot's center to the target rect's center. */
  function distToTargetCenter(
    candidate: { x: number, y: number },
    ownW: number,
    ownH: number,
    target: Rect,
  ): number {
    return Math.hypot(
      candidate.x + ownW / 2 - (target.x + target.w / 2),
      candidate.y + ownH / 2 - (target.y + target.h / 2),
    )
  }

  /**
   * Build {target rect, all candidates ordered by distance, filtered by maxDist}.
   *  Returns null when the target isn't placed.
   */
  function nearTargetCandidates(
    targetKey: string,
    ownW: number,
    ownH: number,
    pointerGap: number,
    extraSlots: Array<{ x: number, y: number }> | undefined,
    maxDist: number,
  ): { target: Rect, ordered: Array<{ x: number, y: number, d: number }> } | null {
    const tPos = positions.get(targetKey)
    const tSize = sizes.get(targetKey)
    if (!tPos || !tSize)
      return null
    const target: Rect = { x: tPos.x, y: tPos.y, w: tSize.w, h: tSize.h }
    const slots = candidatesAroundTarget(target, ownW, ownH, pointerGap)
    if (extraSlots)
      slots.push(...extraSlots)
    const ordered = slots
      .map(c => ({ ...c, d: distToTargetCenter(c, ownW, ownH, target) }))
      .filter(c => c.d <= maxDist)
      .sort((a, b) => a.d - b.d)
    return { target, ordered }
  }

  interface NearTargetOpts {
    /** Key of the target item. Its rect is read from the engine. */
    targetKey: string
    /** Distance cap (slot center to target center). Slots farther than this are skipped. */
    maxDist: number
    /** Additional candidate slots beyond the four cardinal sides. */
    extraSlots?: Array<{ x: number, y: number }>
    /** Visual gap between target and the placed card. Defaults to 20. */
    pointerGap?: number
  }

  /**
   * Place `key` at the closest free target-adjacent slot whose distance to
   *  `targetKey` is below `maxDist`. Probes the four cardinal sides plus any
   *  caller-provided `extraSlots` (e.g. a gutter slot between target and its
   *  tree parent). Non-destructive — no other items move. Returns true on
   *  commit, false if no candidate fit (caller can fall through to placeNew).
   */
  function placeNearTarget(key: string, w: number, h: number, opts: NearTargetOpts): boolean {
    const built = nearTargetCandidates(
      opts.targetKey,
      w,
      h,
      opts.pointerGap ?? 20,
      opts.extraSlots,
      opts.maxDist,
    )
    if (!built)
      return false
    for (const c of built.ordered) {
      if (tryPlaceAt(key, c.x, c.y, w, h))
        return true
    }
    return false
  }

  interface RelocateNearerOpts {
    targetKey: string
    /** Only relocate if a candidate is at least this many pixels closer than the current position. */
    hysteresis: number
    extraSlots?: Array<{ x: number, y: number }>
    pointerGap?: number
  }

  /**
   * Hysteresis-guarded relocation. If `key` is already placed and a candidate
   *  slot near `targetKey` is at least `hysteresis` pixels closer (center-to-
   *  center) than the current position, move there. Prevents thrashing when
   *  the target nudges by a few pixels each render. Returns true on commit.
   */
  function tryRelocateNearer(key: string, w: number, h: number, opts: RelocateNearerOpts): boolean {
    const currentPos = positions.get(key)
    const tPos = positions.get(opts.targetKey)
    const tSize = sizes.get(opts.targetKey)
    if (!currentPos || !tPos || !tSize)
      return false
    const currentDist = distToTargetCenter(currentPos, w, h, { x: tPos.x, y: tPos.y, w: tSize.w, h: tSize.h })
    const threshold = currentDist - opts.hysteresis
    if (threshold <= 0)
      return false
    return placeNearTarget(key, w, h, {
      targetKey: opts.targetKey,
      maxDist: threshold,
      extraSlots: opts.extraSlots,
      pointerGap: opts.pointerGap,
    })
  }

  /**
   * Non-destructive attempt: place at (x, y) only if no currently-placed item
   * would overlap. Used by callers (e.g. DS-view pointer placement) that want
   * to probe several candidate slots and fall through to another strategy if
   * none fit. Unlike `displaceAndPlace`, no other items move.
   *
   * Idempotent on re-entry: if the key is already positioned at the same
   * (x, y), no version bump. Without this guard a caller that re-runs on
   * every reactive tick (DataStructureView's onUpdated -> measureAndPlace)
   * would re-commit the same slot, bump version, trigger another render,
   * and loop.
   */
  function tryPlaceAt(key: string, x: number, y: number, w: number, h: number): boolean {
    const existing = positions.get(key)
    if (existing && existing.x === x && existing.y === y) {
      sizes.set(key, { w, h })
      return true
    }
    const rect: Rect = { x, y, w, h }
    for (const { rect: r } of getOccupiedKeyed(key)) {
      if (rectsOverlap(rect, r))
        return false
    }
    sizes.set(key, { w, h })
    positions.set(key, { x, y })
    version.value++
    return true
  }

  /**
   * Place an item at a specific position, displacing any conflicting items.
   * Returns the list of displaced keys (caller can check for active drag conflicts).
   */
  function displaceAndPlace(key: string, x: number, y: number, w: number, h: number): string[] {
    sizes.set(key, { w, h })
    const target: Rect = { x, y, w, h }

    // Find all conflicting items
    const occupiedKeyed = getOccupiedKeyed(key)
    const displaced: string[] = []

    for (const item of occupiedKeyed) {
      if (rectsOverlap(target, item.rect))
        displaced.push(item.key)
    }

    // Remove conflicting items temporarily
    for (const k of displaced)
      positions.delete(k)

    // Place the target item
    positions.set(key, { x, y })

    // Re-place displaced items using incremental occupied list
    const container = options.containerSize?.()
    const occupied = getOccupied()
    for (const k of displaced) {
      const size = sizes.get(k)
      if (!size)
        continue
      const newPos = findEmptySpace(size.w, size.h, occupied, container)
      positions.set(k, newPos)
      occupied.push({ x: newPos.x, y: newPos.y, w: size.w, h: size.h })
    }

    version.value++
    return displaced
  }

  /**
   * Full re-layout: clear all positions, re-place in order.
   * Tree items should be placed first (via placeRelative after this), then singletons.
   */
  function reLayout(orderedKeys: { key: string, w: number, h: number }[]) {
    positions.clear()

    const container = options.containerSize?.()
    const occupied: Rect[] = []
    for (const { key, w, h } of orderedKeys) {
      sizes.set(key, { w, h })
      const pos = findEmptySpace(w, h, occupied, container)
      positions.set(key, pos)
      occupied.push({ x: pos.x, y: pos.y, w, h })
    }

    version.value++
  }

  // ---- Space finding ----

  function findEmptySpace(w: number, h: number, occupied: Rect[], container: { w: number, h: number } | null | undefined): { x: number, y: number } {
    const origin = getViewOrigin()
    const viewW = container ? container.w : Infinity
    const maxW = origin.x + viewW
    const maxH = container ? origin.y + container.h : Infinity

    // If item is wider than viewport, just find a clear
    // Y row starting at origin.x — horizontal overflow is fine (user can pan).
    const widerThanViewport = w > viewW

    const candidateYs = new Set<number>([origin.y])
    for (const r of occupied) {
      candidateYs.add(r.y)
      candidateYs.add(r.y + r.h + gap)
    }
    const sortedYs = [...candidateYs].sort((a, b) => a - b)

    // First pass: try to fit within visible viewport
    for (const tryY of sortedYs) {
      if (tryY + h > maxH)
        continue

      if (widerThanViewport) {
        // Wide items: place at origin.x, check only vertical clearance
        const candidate: Rect = { x: origin.x, y: tryY, w, h }
        if (!overlapsAny(candidate, occupied))
          return { x: origin.x, y: tryY }
        continue
      }

      let tryX = origin.x
      for (let attempts = 0; attempts < 50; attempts++) {
        if (tryX + w > maxW)
          break
        const candidate: Rect = { x: tryX, y: tryY, w, h }
        if (!overlapsAny(candidate, occupied))
          return { x: tryX, y: tryY }
        const blocker = findOverlap(candidate, occupied)
        if (blocker)
          tryX = blocker.x + blocker.w + gap
        else
          tryX += gap
      }
    }

    // Second pass: place outside viewport (reachable via panning)
    let maxBottom = origin.y
    for (const r of occupied)
      maxBottom = Math.max(maxBottom, r.y + r.h + gap)
    return { x: origin.x, y: maxBottom }
  }

  // ---- Collision detection ----

  function overlapsAny(candidate: Rect, occupied: Rect[]): boolean {
    return occupied.some(r => rectsOverlap(candidate, r))
  }

  function findOverlap(candidate: Rect, occupied: Rect[]): Rect | undefined {
    return occupied.find(r => rectsOverlap(candidate, r))
  }

  function rectsOverlap(a: Rect, b: Rect): boolean {
    return a.x < b.x + b.w + gap
      && a.x + a.w + gap > b.x
      && a.y < b.y + b.h + gap
      && a.y + a.h + gap > b.y
  }

  /**
   * Remove positions of items that overlap with any item in the given set.
   * Returns the keys that were evicted (so they can be re-placed later).
   */
  function evictOverlapping(protectedKeys: Set<string>): string[] {
    const protectedRects: Rect[] = []
    for (const k of protectedKeys) {
      const pos = positions.get(k)
      const size = sizes.get(k)
      if (pos && size)
        protectedRects.push({ x: pos.x, y: pos.y, w: size.w, h: size.h })
    }
    if (protectedRects.length === 0)
      return []

    const evicted: string[] = []
    for (const [k, pos] of positions) {
      if (protectedKeys.has(k))
        continue
      const size = sizes.get(k)
      if (!size)
        continue
      const itemRect: Rect = { x: pos.x, y: pos.y, w: size.w, h: size.h }
      if (overlapsAny(itemRect, protectedRects)) {
        evicted.push(k)
      }
    }

    for (const k of evicted)
      positions.delete(k)

    if (evicted.length > 0)
      version.value++

    return evicted
  }

  // ---- Lifecycle ----

  function remove(key: string) {
    positions.delete(key)
    sizes.delete(key)
    version.value++
  }

  function retainOnly(keys: Set<string>) {
    let changed = false
    for (const k of positions.keys()) {
      if (!keys.has(k)) {
        positions.delete(k)
        sizes.delete(k)
        changed = true
      }
    }
    if (changed)
      version.value++
  }

  /** Clear positions only (keep sizes for immediate re-placement). */
  function clearPositions() {
    positions.clear()
    version.value++
  }

  function clear() {
    positions.clear()
    sizes.clear()
    version.value++
  }

  /** Bounding box of all placed items (null when empty). */
  function getContentBounds(): { minX: number, minY: number, maxX: number, maxY: number, maxItemW: number, maxItemH: number } | null {
    // eslint-disable-next-line ts/no-unused-expressions
    version.value
    if (positions.size === 0)
      return null
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    let maxItemW = 0
    let maxItemH = 0
    for (const [k, pos] of positions) {
      const size = sizes.get(k) ?? { w: 0, h: 0 }
      minX = Math.min(minX, pos.x)
      minY = Math.min(minY, pos.y)
      maxX = Math.max(maxX, pos.x + size.w)
      maxY = Math.max(maxY, pos.y + size.h)
      maxItemW = Math.max(maxItemW, size.w)
      maxItemH = Math.max(maxItemH, size.h)
    }
    return { minX, minY, maxX, maxY, maxItemW, maxItemH }
  }

  return {
    getPosition,
    setPosition,
    getSize,
    setSize,
    placeNew,
    placeRelative,
    placeNearTarget,
    tryRelocateNearer,
    tryPlaceAt,
    displaceAndPlace,
    reLayout,
    remove,
    retainOnly,
    clear,
    getContentBounds,
    evictOverlapping,
    clearPositions,
    version: readonly(version),
  }
}
