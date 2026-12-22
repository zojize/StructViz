<script setup lang="ts">
import { computed } from 'vue'
import { useActiveAdapter } from '~/language-support/injection'
import MemoryMapByteCell from './MemoryMapByteCell.vue'

const props = defineProps<{
  /** Address of the first byte in this row */
  rowStart: number
  /** Number of bytes to display per row */
  bytesPerRow: number
  /** Total buffer length — used to clamp out-of-range addresses */
  bufferLength: number
}>()

defineEmits<{
  hover: [address: number | null]
  click: [address: number]
}>()

const adapter = useActiveAdapter()

/** Per-cell info for each of the bytesPerRow slots in the row. Byte value +
 *  written status come from the memory lens; typed shape (kind / padding /
 *  allocation boundary) from the values lens; dead/freed status from the
 *  memory lens's `isByteDead` (the values lens excludes dead storage by
 *  design, so death is a memory concern, not a values one). All three lens
 *  reads self-tap the adapter version (design §2.2), so no manual tap is
 *  needed here — the row still re-renders each step for MIPS (values null;
 *  memory.readByte/isByteWritten keep tapping). */
const cells = computed(() => {
  const values = adapter.value.values
  const memory = adapter.value.memory
  return Array.from({ length: props.bytesPerRow }, (_, i) => {
    const addr = props.rowStart + i
    // Word-aligned cell that isn't the row's own start — draws a subtle
    // inset divider so 4-byte words visually group within the row. The
    // row's first cell never gets one; the row boundary already delimits it.
    const wordStart = addr % 4 === 0 && addr !== props.rowStart
    if (addr >= props.bufferLength) {
      return { addr, inBuffer: false, reservedLabel: null, byte: 0, hasAllocation: false, isPadding: false, isDead: false, isBoundary: false, isLive: false, kind: null, wordStart }
    }
    const reserved = memory?.reserved?.find(span => addr >= span.base && addr < span.base + span.size)
    if (reserved) {
      return { addr, inBuffer: true, reservedLabel: reserved.label, byte: 0, hasAllocation: false, isPadding: false, isDead: false, isBoundary: false, isLive: false, kind: null, wordStart }
    }
    // Owning leaf node (null for unallocated / dead / MIPS). `root.loc.address`
    // is the top-level allocation base — a boundary when it equals this byte.
    const node = values?.at(addr) ?? null
    const isPadding = node?.kind === 'padding'
    return {
      addr,
      inBuffer: true,
      reservedLabel: null,
      byte: memory?.readByte(addr) ?? 0,
      hasAllocation: node !== null,
      isPadding,
      isDead: memory?.isByteDead(addr) ?? false,
      isBoundary: node != null && node.root.loc.address === addr,
      isLive: memory?.isByteWritten(addr) ?? false,
      kind: node && !isPadding ? node.kind : null,
      wordStart,
    }
  })
})

/** Address label width auto-adjusts: 4 hex digits for 16-bit address spaces
 *  (cpp), 8 digits for 32-bit (SPIM). */
const addrLabel = computed(() => {
  const padded = props.rowStart > 0xFFFF ? 8 : 4
  return `0x${props.rowStart.toString(16).padStart(padded, '0')}`
})
</script>

<template>
  <div class="flex items-center gap-0 text-xs font-mono">
    <!-- Address label (left-aligned to row start). Width sized for the
         widest label (32-bit / 8-digit hex); 16-bit address spaces leave
         the extra room as left padding rather than rendering at varying
         widths across columns. -->
    <span class="w-18 shrink-0 pr-1.5 text-right text-[10px] text-gray-400 leading-7 dark:text-gray-500">
      {{ addrLabel }}
    </span>

    <!-- 8 byte cells side-by-side -->
    <template v-for="cell in cells" :key="cell.addr">
      <!-- Producer-defined reserved storage — non-interactive badge -->
      <div
        v-if="cell.reservedLabel"
        class="h-7 w-8 flex shrink-0 items-center justify-center"
      >
        <span class="rounded bg-gray-200 px-0.5 py-0.5 text-[8px] text-gray-500 leading-none dark:bg-gray-700 dark:text-gray-400">
          {{ cell.reservedLabel }}
        </span>
      </div>

      <!-- Out-of-buffer slot — blank placeholder -->
      <div
        v-else-if="!cell.inBuffer"
        class="h-7 w-8 shrink-0"
      />

      <!-- Normal interactive byte cell -->
      <MemoryMapByteCell
        v-else
        :address="cell.addr"
        :byte="cell.byte"
        :has-allocation="cell.hasAllocation"
        :is-padding="cell.isPadding"
        :is-dead="cell.isDead"
        :is-boundary="cell.isBoundary"
        :is-live="cell.isLive"
        :kind="cell.kind"
        :word-start="cell.wordStart"
        class="w-8 shrink-0"
        @hover="$emit('hover', $event)"
        @click="$emit('click', $event)"
      />
    </template>
  </div>
</template>
