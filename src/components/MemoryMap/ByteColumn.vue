<script setup lang="ts">
import type { MemoryRegionView } from '~/composables/adapters/types'
import { refThrottled, useElementSize, useVirtualList } from '@vueuse/core'
import { computed, nextTick, onActivated, onMounted, shallowRef, useTemplateRef, watch } from 'vue'
import { useActiveAdapter } from '~/composables/adapters/registry'
import ByteMapOverlay from './ByteMapOverlay.vue'
import { computeBytesPerRow } from './layoutMath'
import MemoryMapByteRow from './MemoryMapByteRow.vue'

const props = defineProps<{
  region: MemoryRegionView
  selected?: number | null
  changed?: Set<number>
  lhs?: ReadonlySet<number>
  rhs?: ReadonlySet<number>
  /** Whether the parent splitpane is being dragged. We freeze our width
   *  during drag to avoid mid-drag bytes-per-row reflow. */
  isDragging?: boolean
  /** Initial scroll target — used when an auto region is just promoted
   *  to a sticky column and the parent wants the user to land on the
   *  meaningful (non-zero) content rather than the empty padding rows
   *  at the region's base. Only honored once on mount. */
  initialScrollAddress?: number
}>()

const emit = defineEmits<{
  hover: [address: number | null]
  click: [address: number]
  close: []
}>()

const adapter = useActiveAdapter()

// ---- Layout constants ----
// Address label is w-18 (72px) — sized to fit 0x12345678 for 32-bit
// address spaces (SPIM); 16-bit cpp addresses leave extra
// padding on the left.
const ADDRESS_LABEL_WIDTH = 72
const BYTE_CELL_WIDTH = 32
const ROW_HEIGHT = 28

// ---- Width measurement (drag-aware) ----

const sizerRef = useTemplateRef<HTMLElement>('col-sizer')
const { width: rawWidth } = useElementSize(sizerRef)
const throttledWidth = refThrottled(rawWidth, 60)
const committedWidth = shallowRef(0)
watch(throttledWidth, (w) => {
  if (!props.isDragging)
    committedWidth.value = w
}, { immediate: true })
watch(() => props.isDragging, (dragging) => {
  if (!dragging)
    committedWidth.value = rawWidth.value
})

const bytesPerRow = computed(() => computeBytesPerRow(committedWidth.value, ADDRESS_LABEL_WIDTH, BYTE_CELL_WIDTH))

/** Pixel width of a single byte row (address label + N byte cells). The
 *  shared virtual-space box is exactly this wide and CSS-centered via auto
 *  margins, so the overlay — nested inside that box — stays aligned with the
 *  byte cells by construction, with no measured horizontal offset and no
 *  per-frame JS. Frozen during a drag alongside `bytesPerRow`, so the box
 *  width always matches the (also frozen) rows. */
const rowWidth = computed(() => ADDRESS_LABEL_WIDTH + bytesPerRow.value * BYTE_CELL_WIDTH)

// ---- Row addresses ----

const rows = computed<number[]>(() => {
  void adapter.value.version.value
  const { base, size } = props.region
  const bpr = bytesPerRow.value
  const out: number[] = []
  for (let a = base; a < base + size; a += bpr)
    out.push(a)
  return out
})

const totalHeight = computed(() => rows.value.length * ROW_HEIGHT)

const bufferLength = computed(() => props.region.base + props.region.size)

// ---- Virtualization ----

const {
  list,
  scrollTo,
  containerProps,
  wrapperProps,
} = useVirtualList(rows, { itemHeight: ROW_HEIGHT })

defineExpose({ scrollToAddress })

/** Public method: bring `address` into view. Retries via rAF if the column
 *  hasn't been measured yet (caller may invoke this immediately after the
 *  column was promoted/mounted, before the ResizeObserver has fired).
 *
 *  Sets scrollTop directly on the scroll container — useVirtualList's
 *  `scrollTo` was unreliable here because the container element isn't yet
 *  bound when we want to scroll on initial mount. */
function scrollToAddress(address: number, retries = 60) {
  const bpr = bytesPerRow.value
  const containerEl = (containerProps.ref as { value: HTMLElement | null })?.value
  // Retry conditions:
  //   - bpr <= 0: column width not yet measured
  //   - containerEl null: ref not yet bound
  //   - scrollHeight too small: useVirtualList's wrapper height hasn't
  //     grown yet (its layout settles a frame after width is measured) —
  //     setting scrollTop before then gets clamped to 0 by the browser
  const targetTop = bpr > 0 ? Math.floor((address - props.region.base) / bpr) * ROW_HEIGHT : 0
  if (bpr <= 0 || !containerEl || containerEl.scrollHeight < targetTop + ROW_HEIGHT) {
    if (retries > 0)
      requestAnimationFrame(() => scrollToAddress(address, retries - 1))
    return
  }
  containerEl.scrollTop = targetTop
}

// ---- Heap-style auto-scroll-to-bottom ----
// Heap's interesting bytes sit at the high end (allocations grow downward).
// Snap to the last row on width change and on KeepAlive re-activation. Other
// regions get the natural top-anchored scroll position.
const isHeapStyle = computed(() => props.region.id === 'heap')
watch(bytesPerRow, (bpr) => {
  if (bpr <= 0 || !isHeapStyle.value)
    return
  nextTick().then(() => scrollTo(rows.value.length - 1))
})
onActivated(() => {
  if (!isHeapStyle.value || bytesPerRow.value <= 0)
    return
  nextTick().then(() => scrollTo(rows.value.length - 1))
})

// ---- Initial scroll: either the caller-provided address (auto-promoted
//      regions land on their first non-zero content) or the legacy MIPS
//      hack for stack-rooted-at-0 columns. ----
let initialScrolled = false
watch(
  () => props.initialScrollAddress,
  (addr) => {
    if (initialScrolled || addr == null)
      return
    initialScrolled = true
    // scrollToAddress retries via rAF until bpr is measured AND the
    // wrapper has grown enough to absorb the target scrollTop.
    scrollToAddress(addr)
  },
  { immediate: true },
)
onMounted(() => {
  if (props.region.id !== 'stack' || props.region.base !== 0)
    return
  // Only the "stack region rooted at 0" case (cpp) wants this
  // hack; SPIM's stack has a meaningful base anchored to $sp already.
  const tryScroll = (frames: number) => {
    if (initialScrolled)
      return
    if (bytesPerRow.value <= 0) {
      if (frames > 0)
        requestAnimationFrame(() => tryScroll(frames - 1))
      return
    }
    const targetAddr = 100
    if (targetAddr < props.region.base + props.region.size) {
      const targetRow = Math.max(0, Math.floor(targetAddr / bytesPerRow.value) - 1)
      scrollTo(targetRow)
    }
    initialScrolled = true
  }
  tryScroll(60)
})
</script>

<template>
  <div class="min-h-0 flex flex-1 flex-col border border-gray-200 rounded-lg dark:border-gray-800">
    <div class="sticky top-0 z-10 flex items-center justify-between gap-1.5 border-b border-gray-200 rounded-t-lg bg-gray-50 px-2 py-1.5 dark:border-gray-700 dark:bg-gray-900">
      <span class="min-w-0 truncate text-[10px] text-gray-500 font-semibold tracking-wide uppercase dark:text-gray-400">
        {{ region.label }}
      </span>
      <div class="flex shrink-0 items-center gap-1.5">
        <span class="text-[10px] text-gray-400 font-mono dark:text-gray-500">
          0x{{ region.base.toString(16).padStart(region.base > 0xFFFF ? 8 : 4, '0') }}
          +{{ region.size }}
        </span>
        <!-- Close button — every column is closable. Closed regions show
             up in the parent's "jump to" dropdown so they can be re-
             opened later in the session. -->
        <button
          :data-testid="`close-${region.id}`"
          class="i-carbon-close h-3.5 w-3.5 cursor-pointer text-gray-400 hover:text-gray-700 dark:hover:text-gray-300"
          title="Close this region"
          @click="emit('close')"
        />
      </div>
    </div>

    <!-- Width sizer (not scrollable) -->
    <div ref="col-sizer" class="w-full" />

    <!-- Virtualized scroll container -->
    <div
      v-bind="containerProps"
      data-overlay-clip-region
      class="scrollbar-hidden relative min-h-0 flex-1 overflow-x-auto overflow-y-auto overscroll-none"
    >
      <!-- Shared virtual-space box: exactly one row wide, centered by auto
           margins (which clamp at 0 — a pane thinner than the row pins the
           box left and scrolls, instead of flex-centering's clipped
           overflow). Rows AND the overlay live inside, so the overlay tracks
           any horizontal movement natively — no measured offset, no throttle.
           `flow-root` establishes a block formatting context so useVirtualList's
           wrapper `margin-top` (its vertical virtual offset) is contained here
           instead of collapsing through and inflating the scroll height. -->
      <div
        v-show="committedWidth > 0"
        class="relative mx-auto flow-root"
        :style="{ width: `${rowWidth}px`, height: `${totalHeight}px` }"
      >
        <div v-bind="wrapperProps" class="flex flex-col">
          <MemoryMapByteRow
            v-for="item in list"
            :key="item.index"
            :row-start="item.data"
            :bytes-per-row="bytesPerRow"
            :buffer-length="bufferLength"
            @hover="addr => emit('hover', addr)"
            @click="addr => emit('click', addr)"
          />
        </div>
        <div class="pointer-events-none absolute inset-0">
          <ByteMapOverlay
            :region="region.id"
            :region-start="region.base"
            :region-end="region.base + region.size"
            :bytes-per-row="bytesPerRow"
            :cell-width="BYTE_CELL_WIDTH"
            :row-height="ROW_HEIGHT"
            :label-width="ADDRESS_LABEL_WIDTH"
            :lhs="lhs ?? new Set()"
            :rhs="rhs ?? new Set()"
            :changed="changed ?? new Set()"
            :selected-address="selected ?? null"
          />
        </div>
      </div>
    </div>
  </div>
</template>
