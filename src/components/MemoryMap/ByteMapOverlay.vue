<script setup lang="ts">
import type { HighlightKind } from './highlightColors'
import type { OverlayGeometry } from './overlayGeometry'
import { computed } from 'vue'
import { useActiveAdapter } from '~/composables/adapters/registry'
import { useHoverHighlight } from '~/composables/useHoverHighlight'
import { BOOST_STROKE, BOOST_WIDTH, SVG_STYLES } from './highlightColors'
import { allocationPath } from './overlayGeometry'

const props = defineProps<{
  /** Region identifier (formerly 'stack' | 'heap'; now arbitrary so region-
   *  driven byte columns can pass their adapter-declared id through). Used
   *  by overlay code only as a hint for region-specific styling. */
  region: string
  regionStart: number
  /** exclusive */
  regionEnd: number
  bytesPerRow: number
  cellWidth: number
  rowHeight: number
  labelWidth: number
  /** Horizontal gutter when rows are centered — see OverlayGeometry docs. */
  xOffset: number
  lhs: ReadonlySet<number>
  rhs: ReadonlySet<number>
  changed: ReadonlySet<number>
  selectedAddress: number | null
}>()

const hover = useHoverHighlight()
const adapter = useActiveAdapter()

interface OverlayShape {
  key: string
  kind: HighlightKind
  boost: boolean
  /** SVG path `d` tracing the allocation's perimeter, already stroke-inset. */
  d: string
}

const geometry = computed<OverlayGeometry>(() => ({
  bytesPerRow: props.bytesPerRow,
  cellWidth: props.cellWidth,
  rowHeight: props.rowHeight,
  labelWidth: props.labelWidth,
  xOffset: props.xOffset,
  regionStart: props.regionStart,
}))

// Precedence: selected > lhs > rhs > changed > hover.
function kindFor(base: number, size: number): { kind: HighlightKind, boost: boolean } | null {
  const touches = (s: ReadonlySet<number>) => {
    for (let i = 0; i < size; i++) {
      if (s.has(base + i))
        return true
    }
    return false
  }
  const isSelected = props.selectedAddress !== null
    && props.selectedAddress >= base && props.selectedAddress < base + size
  const isHover = hover.address.value !== null
    && hover.address.value >= base && hover.address.value < base + size
  const arrow = hover.pointerArrow.value
  const isArrowSource = arrow !== null
    && arrow.source >= base && arrow.source < base + size
  const isArrowTarget = arrow !== null
    && arrow.target >= base && arrow.target < base + size
  const isLhs = touches(props.lhs)
  const isRhs = touches(props.rhs)
  const isChanged = touches(props.changed)

  if (isSelected)
    return { kind: 'selected', boost: false }
  if (isLhs)
    return { kind: 'lhs', boost: isHover || isArrowSource || isArrowTarget }
  if (isRhs)
    return { kind: 'rhs', boost: isHover || isArrowSource || isArrowTarget }
  if (isChanged)
    return { kind: 'changed', boost: isHover || isArrowSource || isArrowTarget }
  // When an arrow is active, colour the two ends differently so the tail and
  // head are distinguishable at a glance (violet = source, amber = target).
  if (isArrowSource)
    return { kind: 'pointer-source', boost: false }
  if (isArrowTarget)
    return { kind: 'pointer-target', boost: false }
  if (isHover)
    return { kind: 'hover', boost: false }
  return null
}

/**
 * True when `addr` is not covered by a live (non-dead) allocation. Adapters
 * without an allocation model (SPIM: `state.allocations` is permanently
 * empty) report every address as loose; cpp/mips-subset report it only for
 * addresses outside any current allocation (e.g. an uninitialized byte).
 */
function isLooseByte(addr: number): boolean {
  const alloc = adapter.value.query.findAllocation(addr)
  return !alloc || alloc.dead
}

const shapes = computed<OverlayShape[]>(() => {
  // Reactive dep — mem is markRaw so space.version wouldn't track; use the
  // interpreter's memoryVersion which the whole codebase uses for this.
  // eslint-disable-next-line ts/no-unused-expressions
  adapter.value.version.value

  const out: OverlayShape[] = []
  const g = geometry.value
  for (const alloc of adapter.value.state.allocations.values()) {
    if (alloc.dead)
      continue
    if (alloc.base < props.regionStart || alloc.base >= props.regionEnd)
      continue
    const pick = kindFor(alloc.base, alloc.size)
    if (!pick)
      continue
    // Inset the path by half the stroke width so the centered stroke fits
    // inside the drawable region (prevents top/bottom clipping at row 0 and
    // last row).
    const inset = SVG_STYLES[pick.kind].strokeWidth / 2
    out.push({
      key: `${alloc.base}-${pick.kind}-${pick.boost ? 'b' : ''}`,
      kind: pick.kind,
      boost: pick.boost,
      d: allocationPath(alloc.base, alloc.size, g, inset),
    })
  }

  // ---- Loose byte shapes ----
  // The allocation loop above is the only shape source, so adapters with no
  // allocation model at all (SPIM) never draw a changed/selected highlight
  // even though `props.changed` / `props.selectedAddress` are populated
  // correctly from the adapter's event stream. The same gap shows up for
  // cpp/mips-subset bytes that sit outside any live allocation (e.g. an
  // uninitialized byte). Cover both by synthesizing per-byte shapes for
  // in-region addresses `isLooseByte` reports as uncovered. Only 'changed'
  // and 'selected' apply here — lhs/rhs/hover/pointer-* are allocation-
  // backed C++ statement concepts with no loose-byte equivalent, so we
  // deliberately don't synthesize shapes for them.
  const looseChanged: number[] = []
  for (const addr of props.changed) {
    if (addr >= props.regionStart && addr < props.regionEnd && isLooseByte(addr))
      looseChanged.push(addr)
  }
  looseChanged.sort((a, b) => a - b)

  const changedInset = SVG_STYLES.changed.strokeWidth / 2
  let runBase = -1
  let runLength = 0
  const flushChangedRun = () => {
    if (runLength === 0)
      return
    out.push({
      key: `loose-${runBase}-changed`,
      kind: 'changed',
      boost: false,
      d: allocationPath(runBase, runLength, g, changedInset),
    })
  }
  for (const addr of looseChanged) {
    if (runLength > 0 && addr === runBase + runLength) {
      runLength++
      continue
    }
    flushChangedRun()
    runBase = addr
    runLength = 1
  }
  flushChangedRun()

  // Selected wins over changed by drawing a second shape on top when the
  // selected byte falls inside a changed run, rather than carving it out of
  // the run — simpler code, and both rendering is acceptable per the spec.
  if (
    props.selectedAddress !== null
    && props.selectedAddress >= props.regionStart
    && props.selectedAddress < props.regionEnd
    && isLooseByte(props.selectedAddress)
  ) {
    out.push({
      key: `loose-${props.selectedAddress}-selected`,
      kind: 'selected',
      boost: false,
      d: allocationPath(props.selectedAddress, 1, g, SVG_STYLES.selected.strokeWidth / 2),
    })
  }

  return out
})
</script>

<template>
  <svg
    class="pointer-events-none absolute inset-0 h-full w-full"
    xmlns="http://www.w3.org/2000/svg"
  >
    <!-- One <path> per shape traces the whole allocation's perimeter, so the
         row-boundary edges between head/middle/tail don't render as internal
         borders. Stroke-inset (applied in `shapes`) keeps the centered stroke
         inside the scroll container's clip region.
         Boost halo: a wider stroke on the same path, drawn UNDER the base
         so its outer 2px shows as a glow around the base stroke. -->
    <g v-for="shape in shapes" :key="shape.key">
      <path
        v-if="shape.boost"
        :d="shape.d"
        fill="none"
        :stroke="BOOST_STROKE"
        :stroke-width="SVG_STYLES[shape.kind].strokeWidth + BOOST_WIDTH * 2"
        stroke-linejoin="round"
      />
      <path
        :d="shape.d"
        :fill="SVG_STYLES[shape.kind].fill ?? 'none'"
        :stroke="SVG_STYLES[shape.kind].stroke"
        :stroke-width="SVG_STYLES[shape.kind].strokeWidth"
        stroke-linejoin="round"
      />
    </g>
  </svg>
</template>
