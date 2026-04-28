<script setup lang="ts">
import type { MemoryRegionView } from '~/composables/adapters/types'
import { refThrottled, useElementSize, useVirtualList } from '@vueuse/core'
import { computed, nextTick, onActivated, onMounted, shallowRef, useTemplateRef, watch } from 'vue'
import { useActiveAdapter } from '~/composables/adapters/registry'
import ByteMapOverlay from './ByteMapOverlay.vue'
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
}>()

const emit = defineEmits<{
  hover: [address: number | null]
  click: [address: number]
}>()

const adapter = useActiveAdapter()

// ---- Layout constants ----
// Address label is w-18 (72px) — sized to fit 0x12345678 for 32-bit
// address spaces (SPIM); 16-bit cpp/mips-subset addresses leave extra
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

const bytesPerRow = computed(() => {
  const available = Math.max(0, committedWidth.value - ADDRESS_LABEL_WIDTH - 16)
  return Math.max(4, Math.floor(available / BYTE_CELL_WIDTH))
})

/** Centered-row gutter offset so the absolute overlay aligns with cells. */
const xOffset = computed(() => {
  const rowWidth = ADDRESS_LABEL_WIDTH + bytesPerRow.value * BYTE_CELL_WIDTH
  return Math.max(0, (committedWidth.value - rowWidth) / 2)
})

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

/** Public method: bring `address` into view. Caller handles same-column
 *  guards (e.g. don't scroll if user is hovering this column already). */
function scrollToAddress(address: number) {
  const bpr = bytesPerRow.value
  if (bpr <= 0)
    return
  const rowIdx = Math.floor((address - props.region.base) / bpr)
  if (rowIdx < 0 || rowIdx >= rows.value.length)
    return
  scrollTo(rowIdx)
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

// ---- Initial scroll for stack-like regions whose interesting content
//      isn't at byte 0 (MIPS templates put their data at byte 100). ----
let initialScrolled = false
onMounted(() => {
  if (props.region.id !== 'stack' || props.region.base !== 0)
    return
  // Only the "stack region rooted at 0" case (cpp + mips-subset) wants this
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
    <div class="sticky top-0 z-10 flex items-center justify-between border-b border-gray-200 rounded-t-lg bg-gray-50 px-2 py-1.5 dark:border-gray-700 dark:bg-gray-900">
      <span class="text-[10px] text-gray-500 font-semibold tracking-wide uppercase dark:text-gray-400">
        {{ region.label }}
      </span>
      <span class="text-[10px] text-gray-400 font-mono dark:text-gray-500">
        0x{{ region.base.toString(16).padStart(region.base > 0xFFFF ? 8 : 4, '0') }}
        +{{ region.size }}
      </span>
    </div>

    <!-- Width sizer (not scrollable) -->
    <div ref="col-sizer" class="w-full" />

    <!-- Virtualized scroll container -->
    <div
      v-bind="containerProps"
      data-overlay-clip-region
      class="scrollbar-hidden relative min-h-0 flex-1 overflow-x-auto overflow-y-auto overscroll-none"
    >
      <div v-show="committedWidth > 0" v-bind="wrapperProps" class="flex flex-col items-center">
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
      <div
        v-show="committedWidth > 0"
        class="pointer-events-none absolute left-0 top-0 w-full"
        :style="{ height: `${totalHeight}px` }"
      >
        <ByteMapOverlay
          :region="region.id"
          :region-start="region.base"
          :region-end="region.base + region.size"
          :bytes-per-row="bytesPerRow"
          :cell-width="BYTE_CELL_WIDTH"
          :row-height="ROW_HEIGHT"
          :label-width="ADDRESS_LABEL_WIDTH"
          :x-offset="xOffset"
          :lhs="lhs ?? new Set()"
          :rhs="rhs ?? new Set()"
          :changed="changed ?? new Set()"
          :selected-address="selected ?? null"
        />
      </div>
    </div>
  </div>
</template>
