<script setup lang="ts">
import type { PointerEdge } from '~/composables/usePointerGraph'
import type { ArrowAnchor, ArrowStyle, FieldDirection } from '~/language-support/contract/display'
import type { Loc, ValueNode } from '~/language-support/contract/values'
import { computed, nextTick, onUpdated, shallowRef, watch } from 'vue'
import CanvasArrow from '~/components/CanvasArrow.vue'
import DSValue from '~/components/DSValue.vue'
import { computeGridInlining } from '~/composables/gridInlining'
import { useHoverHighlight } from '~/composables/useHoverHighlight'
import { useObjectInspection } from '~/composables/useObjectInspection'
import { usePannableCanvas } from '~/composables/usePannableCanvas'
import { usePlacementEngine } from '~/composables/usePlacementEngine'
import { usePointerGraph } from '~/composables/usePointerGraph'
import { useStatementHighlights } from '~/composables/useStatementHighlights'
import { useTreePlacement } from '~/composables/useTreePlacement'
import { useActiveAdapter } from '~/language-support/injection'
import { formatLoc, resolvePointerArrow } from '~/visualization/values'

const props = defineProps<{
  /** Selected root loc (Loc-keyed, design §4). Byte producers pass byteLoc;
   *  the JS producer passes a card's synthetic `#id`/`f<id>:<name>` Loc. */
  selectedLoc?: Loc | null
}>()

const emit = defineEmits<{
  selectNode: [loc: Loc]
}>()

const statementHighlights = useStatementHighlights()

/** Hysteresis threshold for pointer-card relocation: only move a placed
 *  pointer when the improvement exceeds this many pixels, so small target
 *  nudges don't thrash the pointer back and forth. */
const RELOCATION_HYSTERESIS = 40

const adapter = useActiveAdapter()
const hover = useHoverHighlight()
const inspection = useObjectInspection()
const pointerGraph = usePointerGraph(() => adapter.value.values)

/** Top-level value roots (stack locals, caller frames, globals, heap). */
const roots = computed(() => adapter.value.values?.roots() ?? [])

// ---- Whether anything is shown ----

const hasContent = computed(() => roots.value.length > 0)

function isNodeHighlighted(loc: Loc): boolean {
  return hover.loc.value?.key === loc.key
}

/** Selection is Loc-keyed (design §4 / step-5 T7): compare on `loc.key`, so an
 *  addressless JS card selects exactly like a byte-backed cpp allocation. */
function isNodeSelected(loc: Loc): boolean {
  return props.selectedLoc != null && props.selectedLoc.key === loc.key
}

function isStatementLhs(loc: Loc): boolean {
  return statementHighlights.isWrite(loc)
}

function isStatementRhs(loc: Loc): boolean {
  return statementHighlights.isRead(loc)
}

function hasCodeHighlight(loc: Loc): boolean {
  return isStatementLhs(loc) || isStatementRhs(loc)
}

function isHoverBoosted(loc: Loc): boolean {
  return isNodeHighlighted(loc) && hasCodeHighlight(loc) && !isNodeSelected(loc)
}

// ---- Placement engine ----

// ---- Pannable canvas (declared first so panOffset is available to placement) ----

const canvasRef = shallowRef<HTMLElement | null>(null)
const contentRef = shallowRef<HTMLElement | null>(null)

// Forward-declare placement so onDragEnd can reference it
const manualPositions = new Map<string, { x: number, y: number }>()
let placementRef: ReturnType<typeof usePlacementEngine> | undefined

// One-shot flag set by onDragEnd; consumed (and reset) by onUpdated to skip
// the auto-pan that would otherwise undo a user drag out of the viewport.
let suppressAutoPanOnce = false

/** Reactive dep for geometry that isn't tracked by Vue (DOM rects). Bumped
 *  after zoom updates settle into the DOM so the next render of the arrow
 *  overlay re-measures with fresh getBoundingClientRect values. Without this
 *  a zoom click renders one tick with stale rects and arrows appear offset
 *  until the user pans. */
const arrowGeometryTick = shallowRef(0)

const {
  panOffset,
  zoom,
  isPanning,
  didDrag,
  getDragDelta,
  getActiveDragKey,
  panToElement,
  resetPan,
  clampPan,
  setZoom,
  zoomIn,
  zoomOut,
  resetZoom,
} = usePannableCanvas({
  canvasRef,
  hasContent: () => hasContent.value,
  onDragEnd(key, dx, dy) {
    const pos = placementRef?.getPosition(key)
    if (pos) {
      placementRef?.setPosition(key, pos.x + dx, pos.y + dy)
      if (inspection?.enabled.value)
        manualPositions.set(key, { x: pos.x + dx, y: pos.y + dy })
    }
    // Scope/object graphs preserve manual positions across execution. Other
    // producers retain their automatic layout policy after the immediate drop.
    suppressAutoPanOnce = true
  },
  contentBounds: () => placementRef?.getContentBounds() ?? null,
})
const zoomLabel = computed(() => `${Math.round(zoom.value * 100)}%`)

// ---- Placement engine (uses panOffset for viewport-aware placement) ----

const placement = usePlacementEngine({
  gap: 16,
  containerSize: () => {
    if (!canvasRef.value)
      return null
    return { w: canvasRef.value.clientWidth, h: canvasRef.value.clientHeight }
  },
  panOffset: () => ({ x: panOffset.x, y: panOffset.y }),
})
placementRef = placement

/** Grid inlining (Task 8): which single-referrer root cards get swallowed into
 *  a grid card, and which pointer leaves render their target inline. Pure over
 *  the values lens; `referrersOf` is memoized per version so the per-target
 *  call inside the walk is cheap. */
const gridInlining = computed(() => inspection?.enabled.value
  ? { inlinedRootKeys: new Set<string>(), inlineTargets: new Map<string, ValueNode>() }
  : computeGridInlining(
      roots.value,
      target => adapter.value.values?.referrersOf(target.loc).length ?? 0,
    ))

/** Roots that render as their own card: every root MINUS those inlined into a
 *  grid card. The single source of "which cards exist" — the card `v-for`,
 *  placement, and the arrow-anchor map all key off this, so a suppressed root
 *  has no DOM, no placement, and (via locKeyMap) no arrow endpoint. */
const visibleRoots = computed(() =>
  roots.value.filter(node => !gridInlining.value.inlinedRootKeys.has(node.loc.key)),
)

/** Reverse map: `Loc.key` → placement key (O(1) lookup; membership doubles
 *  as "is this a root card"). Inlined roots are absent, so an arrow to/from one
 *  drops automatically (pushConnected/pushDangling skip on a missing key) —
 *  correct because an inlined root has exactly one referrer (now rendered
 *  inline) and no outward edges of its own. */
const locKeyMap = computed(() => {
  const map = new Map<string, string>()
  for (const node of visibleRoots.value)
    map.set(node.loc.key, `item-${node.loc.key}`)
  return map
})

function locKeyToPlaceKey(locKey: string): string | undefined {
  return locKeyMap.value.get(locKey)
}

const treePlacement = useTreePlacement({
  placement,
  pointerGraph,
  locKeyToPlaceKey,
})

/** Resolve a pointer node's target root loc key, or null if the pointer is
 *  null / points outside any live allocation. targetRoot is the value
 *  lens's pre-resolved owning root of the target (null for null/dangling). */
function pointerTargetRootKey(node: ValueNode): string | null {
  if (node.kind !== 'pointer')
    return null
  return node.pointer?.targetRoot?.loc.key ?? null
}

interface PlaceableItem {
  locKey: string
  key: string
  isPointer: boolean
  item: ValueNode
}

const placeableItems = computed((): PlaceableItem[] =>
  visibleRoots.value.map(node => ({
    locKey: node.loc.key,
    key: `item-${node.loc.key}`,
    isPointer: node.kind === 'pointer',
    item: node,
  })),
)

function measureAndPlace(): NodeListOf<HTMLElement> | null {
  const elements = treePlacement.relayout({
    contentEl: contentRef.value,
    items: placeableItems.value,
    fixedKeys: new Set(manualPositions.keys()),
    pointerTargetKey: ({ item }) => {
      const tgt = pointerTargetRootKey(item)
      return tgt !== null ? locKeyToPlaceKey(tgt) : undefined
    },
    pointerTargetLocKey: ({ item }) => pointerTargetRootKey(item),
    relocationHysteresis: RELOCATION_HYSTERESIS,
  })
  for (const [key, pos] of manualPositions) {
    if (!placeableItems.value.some(item => item.key === key)) {
      manualPositions.delete(key)
    }
    else {
      const current = placement.getPosition(key)
      if (current?.x !== pos.x || current?.y !== pos.y)
        placement.setPosition(key, pos.x, pos.y)
    }
  }
  return elements
}

/** Snapshot of content bounds before placement, used to detect layout shifts */
let prevBoundsKey = ''

/** Items still settling — suppress movement transition until placed at real position. */
const settlingKeys = new Set<string>()
/** Previous set of active keys — used to detect enter/leave for animations. */
let prevActiveKeys = new Set<string>()

onUpdated(() => nextTick(() => {
  const els = measureAndPlace()
  if (els)
    animateEnterLeave(els)

  // Step-triggered auto-relayout. When bounds changed AND the content's
  // rendered extents fall outside the viewport, re-run layout and then
  // auto-scale so everything fits.
  const bounds = placement.getContentBounds()
  const canvas = canvasRef.value
  if (bounds && canvas) {
    const boundsKey = `${bounds.minX},${bounds.minY},${bounds.maxX},${bounds.maxY}`
    if (boundsKey !== prevBoundsKey) {
      prevBoundsKey = boundsKey
      // Overflow check MUST operate in screen space — content-space bounds
      // alone don't encode the current zoom. Doing it in content-space would
      // misfire at zoom != 1 and keep re-triggering autoRelayout, freezing
      // the UI under the runaway reaction.
      const z = zoom.value
      const cw = canvas.clientWidth
      const ch = canvas.clientHeight
      const renderedLeft = panOffset.x + bounds.minX * z
      const renderedTop = panOffset.y + bounds.minY * z
      const renderedRight = panOffset.x + bounds.maxX * z
      const renderedBottom = panOffset.y + bounds.maxY * z
      const overflows = renderedLeft < 0 || renderedTop < 0
        || renderedRight > cw - 16 || renderedBottom > ch - 16
      if (!suppressAutoPanOnce && !manualPositions.size && overflows) {
        autoRelayoutInPlace()
        autoScaleToFit()
        // Relayout + scale moved positions → bounds key stored above is now
        // stale. Snap prev to the post-relayout bounds so the next
        // onUpdated doesn't see "bounds changed" and re-enter this branch
        // for the same structural state.
        const nb = placement.getContentBounds()
        if (nb)
          prevBoundsKey = `${nb.minX},${nb.minY},${nb.maxX},${nb.maxY}`
      }
    }
  }
  suppressAutoPanOnce = false

  clampPan()
}))

// Reset pan when DS view becomes empty
watch(hasContent, (has) => {
  if (!has)
    resetPan()
})

// Zoom changes only flow into the CSS transform on contentRef; arrow
// endpoints come from getBoundingClientRect which isn't a Vue dep. After the
// DOM has applied the new scale we bump the tick so the arrow render runs
// again with fresh rects. Without this, the first render after a zoom click
// measures the pre-scale DOM and arrows stay at their old positions until
// the user pans/interacts.
watch(zoom, () => {
  nextTick(() => {
    arrowGeometryTick.value++
  })
})

/** Get the final visual position of an item: placement + transient drag delta.
 *  Uses transform (GPU-accelerated) instead of left/top (triggers layout). */
function getItemStyle(key: string) {
  const pos = placement.getPosition(key)
  const delta = getDragDelta(key)
  const anyDragActive = getActiveDragKey() !== null
  const isSettling = settlingKeys.has(key)
  const noPosition = !pos
  const effectivePos = pos ?? { x: 0, y: 0 }
  return {
    position: 'absolute' as const,
    transform: `translate(${effectivePos.x + delta.x}px, ${effectivePos.y + delta.y}px)`,
    willChange: anyDragActive ? 'transform' : 'auto',
    // No transition during drag, settling (newly placed), or before first position
    transition: anyDragActive || isSettling || noPosition ? 'none' : 'transform 100ms ease-out',
    // Hide items that don't have a position yet (before measureAndPlace runs)
    ...(noPosition && { visibility: 'hidden' as const }),
  }
}

// ---- DS item enter/leave animations (runs after placement in onUpdated) ----

/** Animate fade-in for newly appeared items and fade-out for removed items. */
function animateEnterLeave(els: NodeListOf<HTMLElement>) {
  if (!contentRef.value)
    return
  const currentKeys = new Set<string>()

  for (const el of els) {
    const key = el.dataset.placeKey!
    currentKeys.add(key)
    // New item: fade in and mark settling (suppress movement transition)
    if (!prevActiveKeys.has(key)) {
      settlingKeys.add(key)
      el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 150, easing: 'ease-out' })
      requestAnimationFrame(() => requestAnimationFrame(() => settlingKeys.delete(key)))
    }
  }

  prevActiveKeys = currentKeys
}

// ---- Arrow edges (computed from pointer graph + placement positions) ----

interface ArrowEdge {
  id: string
  fromKey: string
  toKey: string | undefined
  fieldLoc: Loc
  toField?: Loc
  isCycle: boolean
  isDangling: false
  direction: FieldDirection
  color?: string
  arrowStyle?: ArrowStyle
  fallbackStyle?: ArrowStyle
  arrowAnchor?: ArrowAnchor
}

interface DanglingArrowEdge {
  id: string
  fromKey: string
  toKey: undefined
  fieldLoc: Loc
  isCycle: false
  isDangling: true
  danglingLabel: string
  direction: FieldDirection
  color?: string
  arrowStyle?: ArrowStyle
  fallbackStyle?: ArrowStyle
}

const arrowEdges = computed((): (ArrowEdge | DanglingArrowEdge)[] => {
  const edges: (ArrowEdge | DanglingArrowEdge)[] = []
  const graph = pointerGraph.value

  function targetAnchor(toKey: string): ArrowAnchor | undefined {
    const node = graph.nodes.get(toKey)
    return node?.displayHint?.arrowAnchor
  }

  function pushConnected(idPrefix: string, edge: PointerEdge, opts: { isCycle?: boolean, forceStyle?: ArrowStyle } = {}) {
    const fromKey = locKeyToPlaceKey(edge.from.key)
    const toKey = locKeyToPlaceKey(edge.to.key)
    if (!fromKey || !toKey)
      return
    edges.push({
      id: `${idPrefix}${edge.fromField.key}->${edge.to.key}`,
      fromKey,
      toKey,
      fieldLoc: edge.fromField,
      toField: edge.toField,
      isCycle: opts.isCycle ?? false,
      isDangling: false,
      direction: edge.direction,
      color: edge.color,
      arrowStyle: opts.forceStyle ?? edge.style,
      fallbackStyle: edge.fallbackStyle,
      arrowAnchor: targetAnchor(edge.to.key),
    })
  }

  function pushDangling(idPrefix: string, edge: PointerEdge) {
    const fromKey = locKeyToPlaceKey(edge.from.key)
    if (!fromKey)
      return
    edges.push({
      id: `${idPrefix}${edge.fromField.key}`,
      fromKey,
      toKey: undefined,
      fieldLoc: edge.fromField,
      isCycle: false,
      isDangling: true,
      danglingLabel: formatLoc(edge.to),
      direction: edge.direction,
      color: edge.color,
      arrowStyle: edge.style,
      fallbackStyle: edge.fallbackStyle,
    })
  }

  for (const tree of graph.trees) {
    for (const edge of tree.edges)
      pushConnected('', edge)
    for (const edge of tree.cycleEdges)
      pushConnected('cycle-', edge, { isCycle: true, forceStyle: 'bezier' })
  }
  for (const edge of graph.danglingEdges) pushDangling('dangling-', edge)
  // Extra (non-tree) pointer edges: primitive pointer variables, struct fields
  // whose target is not a struct, etc. Rendered with direction 'dynamic' so
  // the arrow picks the nearest borders on both ends.
  for (const edge of graph.extraEdges) pushConnected('extra-', edge)
  for (const edge of graph.extraDanglingEdges) pushDangling('extra-dangling-', edge)

  return edges
})

/**
 * Measure the vertical center of a field element within a placed item,
 * returning the Y position in content-coordinate space.
 */
function measureFieldY(parentKey: string, fieldLoc: Loc): number | undefined {
  if (!contentRef.value)
    return undefined
  const parentEl = contentRef.value.querySelector<HTMLElement>(`[data-place-key="${CSS.escape(parentKey)}"]`)
  if (!parentEl)
    return undefined
  const fieldEl = parentEl.querySelector<HTMLElement>(`[data-field-addr="${CSS.escape(fieldLoc.key)}"]`)
  if (!fieldEl)
    return undefined

  // Touch the tick so the render re-runs once the DOM has actually settled
  // into the new zoom scale. See arrowGeometryTick declaration for context.
  // eslint-disable-next-line ts/no-unused-expressions
  arrowGeometryTick.value
  const parentRect = parentEl.getBoundingClientRect()
  const fieldRect = fieldEl.getBoundingClientRect()
  // Offset within the parent + parent's content-space position.
  // getBoundingClientRect includes the canvas's CSS scale, so the raw screen
  // pixel offset must be divided by zoom to bring it back into content space
  // — otherwise at zoom 2x the arrow stems from 2× the correct field Y.
  const pos = placement.getPosition(parentKey)
  const delta = getDragDelta(parentKey)
  if (!pos)
    return undefined
  const fieldCenterScreen = (fieldRect.top + fieldRect.height / 2) - parentRect.top
  const z = zoom.value || 1
  return pos.y + delta.y + fieldCenterScreen / z
}

/** Get arrow props from a computed edge */
function getArrowProps(edge: ArrowEdge | DanglingArrowEdge) {
  const fromPos = placement.getPosition(edge.fromKey)
  const fromSize = placement.getSize(edge.fromKey)
  const fromDelta = getDragDelta(edge.fromKey)

  const adjustedFromPos = fromPos ? { x: fromPos.x + fromDelta.x, y: fromPos.y + fromDelta.y } : { x: 0, y: 0 }
  const adjustedFromSize = fromSize ?? { w: 0, h: 0 }
  // Object references retain their field anchor even with dynamic routing.
  const fromFieldY = edge.direction !== 'dynamic' || inspection?.enabled.value ? measureFieldY(edge.fromKey, edge.fieldLoc) : undefined

  const common = {
    direction: edge.direction,
    color: edge.color,
    arrowStyle: edge.arrowStyle,
    fallbackStyle: edge.fallbackStyle,
  }

  if (edge.isDangling) {
    return {
      fieldLoc: edge.fieldLoc,
      isCycle: false as const,
      isDangling: true as const,
      fromPos: adjustedFromPos,
      fromSize: adjustedFromSize,
      fromFieldY,
      danglingLabel: (edge as DanglingArrowEdge).danglingLabel,
      ...common,
    }
  }

  const toPos = edge.toKey ? placement.getPosition(edge.toKey) : undefined
  const toSize = edge.toKey ? placement.getSize(edge.toKey) : undefined
  const toDelta = edge.toKey ? getDragDelta(edge.toKey) : { x: 0, y: 0 }

  return {
    fieldLoc: edge.fieldLoc,
    isSelf: edge.fromKey === edge.toKey,
    isCycle: edge.isCycle,
    isDangling: false as const,
    fromPos: adjustedFromPos,
    fromSize: adjustedFromSize,
    fromFieldY,
    toPos: toPos ? { x: toPos.x + toDelta.x, y: toPos.y + toDelta.y } : undefined,
    toSize: toSize ?? undefined,
    toFieldY: edge.toKey && edge.toField ? measureFieldY(edge.toKey, edge.toField) : undefined,
    arrowAnchor: edge.arrowAnchor,
    ...common,
  }
}

// ---- Auto-layout ----

function autoLayout() {
  manualPositions.clear()
  // Clear positions (keep sizes) so measureAndPlace re-places from scratch.
  // Call measureAndPlace immediately so the re-render sees final positions
  // directly — no flash at (0,0).
  placement.clearPositions()
  treePlacement.clearTreeState()
  settlingKeys.clear()
  resetPan()
  measureAndPlace()
  autoScaleToFit()
}

/** Step-triggered variant used from onUpdated when new structure overflows
 *  the viewport. Wipes positions (no user-drag exception — we no longer
 *  treat drags as sticky) and re-places from scratch, but keeps the
 *  current pan / zoom so the viewport frame stays stable. */
function autoRelayoutInPlace() {
  placement.clearPositions()
  treePlacement.clearTreeState()
  settlingKeys.clear()
  measureAndPlace()
}

/** Scale the DS canvas down so the entire content bounding box fits inside
 *  the viewport (with a small padding), then center it. Never zooms in
 *  above 1x, so resting layout stays at the natural card size. Clamps at
 *  MIN_ZOOM when the content is still too large at the smallest allowed
 *  zoom — partial visibility is better than an invisible tangle. */
const AUTO_FIT_PADDING = 24
function autoScaleToFit() {
  const bounds = placement.getContentBounds()
  const canvas = canvasRef.value
  if (!bounds || !canvas)
    return
  const cw = canvas.clientWidth
  const ch = canvas.clientHeight
  const contentW = bounds.maxX - bounds.minX
  const contentH = bounds.maxY - bounds.minY
  if (contentW <= 0 || contentH <= 0)
    return
  // Scale-to-fit along the tighter axis; capped at 1 so we never
  // auto-zoom IN — the user's current zoom preference wins if content
  // already fits at 1x.
  const zoomW = (cw - AUTO_FIT_PADDING * 2) / contentW
  const zoomH = (ch - AUTO_FIT_PADDING * 2) / contentH
  const target = Math.min(1, zoomW, zoomH)
  setZoom(target)
  // Re-center the content in the viewport at whatever zoom setZoom ended
  // at (may be clamped to MIN_ZOOM). Rendered position of a content-space
  // point p is `pan + p * z`; solving for "content center renders at
  // viewport center" gives the expressions below.
  const z = zoom.value
  const cx = (bounds.minX + bounds.maxX) / 2
  const cy = (bounds.minY + bounds.maxY) / 2
  panOffset.x = cw / 2 - z * cx
  panOffset.y = ch / 2 - z * cy
}

// Auto-pan to selected node. The testid is keyed on `loc.key` (not address) so
// the addressless JS producer pans too; querySelector takes the key verbatim in
// the quoted attribute selector (`#`, `:`, `.` are literal inside the quotes).
watch(() => props.selectedLoc, (loc) => {
  if (loc == null)
    return
  panToElement(`[data-testid="ds-item-${loc.key}"]`)
})

// ---- Pointer-arrow hover wiring ----

/** Wired into <CanvasArrow @hover-field>. Extends the existing setField call
 *  (which highlights the field row / pointer card via `data-field-addr`) with
 *  a setPointerArrow so MemoryMap's arrow overlay lights up with primary
 *  emphasis for the same pointer. */
function onArrowHoverField(fieldLoc: Loc | null) {
  if (inspection?.enabled.value) {
    inspection.inspect(fieldLoc)
    return
  }
  hover.setField(fieldLoc)
  if (fieldLoc === null) {
    hover.setPointerArrow(null)
    return
  }
  hover.setPointerArrow(resolvePointerArrow(adapter.value.values, fieldLoc))
}

function onItemEnter(node: ValueNode) {
  if (inspection?.enabled.value) {
    inspection.inspect(node.loc)
    return
  }
  hover.setHover(node.loc, 'ds')
  // Hovering a primitive pointer card mirrors the effect of hovering its
  // byte in ByteMap — MemoryMap draws the primary arrow.
  if (node.kind === 'pointer')
    hover.setPointerArrow(resolvePointerArrow(adapter.value.values, node.loc))
}

function onItemLeave() {
  if (inspection?.enabled.value) {
    inspection.inspect(null)
    return
  }
  hover.setHover(null, null)
}

/** Card click / DSValue navigate bubbles a target Loc up as the selection.
 *  Loc-keyed (design §4): an addressless JS target (`#id`) selects just like a
 *  byte-backed cpp allocation — the host resolves it via `values.at(Loc)`. */
function onNavigate(loc: Loc) {
  emit('selectNode', loc)
}

/** True when a CanvasArrow hover is pointing at the pointer this card holds
 *  (primitive pointer items only — struct fields already highlight via
 *  `data-field-addr` inside DSValue). */
function isArrowSourceItem(node: ValueNode): boolean {
  return node.kind === 'pointer' && hover.fieldLoc.value?.key === node.loc.key
}

watch(() => adapter.value, () => manualPositions.clear())
watch(() => roots.value.length, (count) => {
  if (!count)
    manualPositions.clear()
})

// ---- Color/shape for types ----

const kindColors: Partial<Record<ValueNode['kind'], string>> = {
  int: 'border-blue-400 dark:border-blue-500',
  float: 'border-amber-400 dark:border-amber-500',
  char: 'border-purple-400 dark:border-purple-500',
  bool: 'border-rose-400 dark:border-rose-500',
  // string / undefined are object-language (JS) scalar kinds — a bare
  // `let s = "hi"` / `let u = undefined` root card was previously untinted.
  string: 'border-teal-400 dark:border-teal-500',
  undefined: 'border-gray-300 dark:border-gray-600',
  pointer: 'border-green-400 dark:border-green-500',
  struct: 'border-cyan-400 dark:border-cyan-500',
  array: 'border-orange-400 dark:border-orange-500',
}

const kindBg: Partial<Record<ValueNode['kind'], string>> = {
  int: 'bg-blue-500/5',
  float: 'bg-amber-500/5',
  char: 'bg-purple-500/5',
  bool: 'bg-rose-500/5',
  string: 'bg-teal-500/5',
  undefined: 'bg-gray-500/5',
  pointer: 'bg-green-500/5',
  struct: 'bg-cyan-500/5',
  array: 'bg-orange-500/5',
}
</script>

<template>
  <div
    ref="canvasRef"
    data-testid="ds-view"
    class="relative h-full select-none overflow-hidden"
    :class="hasContent ? (isPanning ? 'cursor-grabbing' : 'cursor-grab') : ''"
  >
    <!-- Tool bar: zoom + auto-layout. Absolutely positioned so the pannable
         canvas surface underneath stays un-obstructed by layout. -->
    <div
      v-if="hasContent"
      class="absolute right-2 top-2 z-10 flex items-center gap-0.5 rounded bg-gray-200/80 p-0.5 text-gray-500 shadow-sm dark:bg-gray-700/80"
    >
      <button
        class="rounded p-1 transition-colors hover:bg-gray-300/80 hover:text-gray-700 dark:hover:bg-gray-600/80 dark:hover:text-gray-300"
        title="Zoom out (Cmd/Ctrl+scroll)"
        aria-label="Zoom out"
        @click="zoomOut()"
      >
        <div class="i-carbon-zoom-out h-3.5 w-3.5" />
      </button>
      <button
        class="min-w-10 rounded px-1 text-[10px] font-mono transition-colors hover:bg-gray-300/80 hover:text-gray-700 dark:hover:bg-gray-600/80 dark:hover:text-gray-300"
        title="Reset zoom"
        :aria-label="`Reset zoom (${zoomLabel})`"
        @click="resetZoom()"
      >
        {{ zoomLabel }}
      </button>
      <button
        class="rounded p-1 transition-colors hover:bg-gray-300/80 hover:text-gray-700 dark:hover:bg-gray-600/80 dark:hover:text-gray-300"
        title="Zoom in (Cmd/Ctrl+scroll)"
        aria-label="Zoom in"
        @click="zoomIn()"
      >
        <div class="i-carbon-zoom-in h-3.5 w-3.5" />
      </button>
      <span class="mx-0.5 h-4 w-px bg-gray-400/40" />
      <button
        class="rounded p-1 transition-colors hover:bg-gray-300/80 hover:text-gray-700 dark:hover:bg-gray-600/80 dark:hover:text-gray-300"
        title="Auto-layout"
        aria-label="Auto-layout"
        @click="autoLayout"
      >
        <div class="i-carbon-flow h-3.5 w-3.5" />
      </button>
    </div>

    <!-- Empty state (outside the pan-transformed layer so it stays centered) -->
    <div v-if="!hasContent" class="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-gray-500 italic">
      No data to display
    </div>

    <div
      ref="contentRef"
      :style="{
        transform: `translate(${panOffset.x}px, ${panOffset.y}px) scale(${zoom})`,
        // Scale around the content's top-left so the pan offset formula
        // (`pan + p*z`) matches the CSS transform composition.
        transformOrigin: '0 0',
      }"
      class="relative"
    >
      <!-- Data items (inlined grid roots excluded — they render inside a grid card) -->
      <div
        v-for="node in visibleRoots"
        :key="node.loc.key"
        :data-testid="`ds-item-${node.loc.key}`"
        :data-shared-reference="inspection?.sharesTarget(node) || undefined"
        v-bind="inspection?.enabled.value ? statementHighlights.accessAttributes(node) : {}"
        :data-drag-key="`item-${node.loc.key}`"
        :data-place-key="`item-${node.loc.key}`"
        class="cursor-pointer border-2 rounded p-1.5 text-xs font-mono transition-colors"
        :class="[
          node.displayHint?.container === 'mapping' ? 'border-amber-400 dark:border-amber-500' : kindColors[node.kind],
          node.displayHint?.container === 'mapping' ? 'bg-amber-500/5' : kindBg[node.kind],
          inspection?.active.value?.pointer?.targetRoot?.loc.key === node.loc.key ? 'outline outline-2 outline-orange-400 bg-orange-500/10!' : '',
          inspection?.activeLoc.value?.key === node.loc.key ? 'ring-1 ring-purple-400/60 bg-purple-500/10!' : '',
          isNodeSelected(node.loc) ? 'outline outline-2 outline-blue-400' : '',
          isHoverBoosted(node.loc) ? 'bg-blue-500/20!' : '',
          !isHoverBoosted(node.loc) && isStatementLhs(node.loc) ? 'bg-blue-500/10!' : '',
          !isHoverBoosted(node.loc) && isStatementRhs(node.loc) && !isStatementLhs(node.loc) ? 'bg-green-500/10!' : '',
          !hasCodeHighlight(node.loc) && isArrowSourceItem(node) ? 'bg-blue-500/15! ring-1 ring-blue-400/40' : '',
          !hasCodeHighlight(node.loc) && isNodeHighlighted(node.loc) && !isArrowSourceItem(node) ? 'bg-blue-500/10!' : '',
          node.scope === 'caller' ? 'border-dotted' : '',
        ]"
        :style="getItemStyle(`item-${node.loc.key}`)"
        @click="!didDrag && (inspection?.enabled.value ? inspection.pin(node.loc) : onNavigate(node.loc))"
        @pointerenter="onItemEnter(node)"
        @pointerleave="onItemLeave()"
      >
        <div class="mb-0.5 flex items-baseline gap-1.5 text-[10px]">
          <span class="text-gray-600 font-semibold dark:text-gray-400">{{ node.label }}</span>
          <span v-if="node.loc.address !== null || node.scope === 'heap'" class="text-slate-600 dark:text-slate-300">{{ formatLoc(node.loc) }}</span>
          <span v-else-if="inspection?.owner(node)" class="text-slate-600 dark:text-slate-300">{{ inspection.owner(node) }}</span>
        </div>
        <DSValue
          :node="node"
          :inline-targets="gridInlining.inlineTargets"
          :suppress-click="didDrag"
          :highlighted-field-loc="inspection?.enabled.value ? inspection.activeLoc.value : hover.fieldLoc.value"

          @navigate="onNavigate"
          @hover-node="hover.setHover($event, 'ds')"
        />
      </div>

      <!-- SVG arrow overlay (after items so it paints on top; h-[1px]/w-[1px] gives it
           a non-zero paint area — browsers skip rendering 0×0 SVGs even with overflow-visible) -->
      <svg v-if="arrowEdges.length > 0" class="pointer-events-none absolute left-0 top-0 z-10 h-[1px] w-[1px] overflow-visible">
        <CanvasArrow
          v-for="edge in arrowEdges"
          :key="edge.id"
          v-bind="getArrowProps(edge)"
          :highlighted="inspection?.enabled.value && inspection.activeLoc.value?.key === edge.fieldLoc.key"
          @hover-field="onArrowHoverField"
        />
      </svg>
    </div>
  </div>
</template>
