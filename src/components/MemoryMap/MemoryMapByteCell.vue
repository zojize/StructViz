<script setup lang="ts">
import { computed } from 'vue'
import { byteLoc } from '~/language-support/contract/values'

/** Byte-cell colour kinds — the subset of value-node kinds the byte view tints. */
type Kind = 'int' | 'float' | 'char' | 'bool' | 'pointer' | 'struct' | 'array'

const props = defineProps<{
  address: number
  byte: number
  /** True when a live value node owns this byte (drives typed colouring). */
  hasAllocation: boolean
  isPadding: boolean
  /**
   * True when this byte belongs to freed/dead storage the producer still
   * tracks (cpp `free`/`delete`/scope-exit). Sourced from
   * `memory.isByteDead()` — the values lens excludes dead storage (it only
   * answers "what LIVE value is here"), so this is a separate signal rather
   * than something derivable from `hasAllocation`. Takes precedence over
   * both the typed (`hasAllocation`) and alive-but-untyped (`isLive`)
   * styling: a freed byte renders struck-through/dimmed even though it's
   * still `isLive` (was written before being freed).
   */
  isDead: boolean
  /** When true, show a border-left allocation-boundary indicator */
  isBoundary?: boolean
  /**
   * Byte was written by the program but isn't covered by an allocation.
   * Used by languages (e.g. MIPS) that store to memory without registering
   * structured allocations. Drives a neutral, visible "alive but untyped"
   * style — distinct from kind-coloured (allocated + typed) and from
   * dim-transparent (uninitialized).
   */
  isLive?: boolean
  /** Value-node kind of the owning leaf (from the values lens); drives
   *  colour-coding. Only the recognised byte kinds tint; anything else
   *  (padding / unallocated / string / undefined) reads as null. */
  kind?: string | null
  /**
   * True when this cell begins a 4-byte word and isn't the row's first
   * cell. Draws a subtle inset left-edge divider (box-shadow, not a
   * border) so words visually group WITHOUT changing the cell's box
   * geometry — ByteMapOverlay computes highlight rects from
   * `bytesPerRow × cellWidth` on a uniform grid and must stay aligned.
   */
  wordStart?: boolean
}>()

defineEmits<{
  hover: [address: number | null]
  click: [address: number]
}>()

const hex = computed(() => props.byte.toString(16).padStart(2, '0'))

/** Glue anchor for this cell — the byte-producer Loc key (hex, no 0x). The
 *  ArrowOverlay and AllocationMap resolve `[data-loc="<key>"]` to draw
 *  arrows / scroll, so the stamped value must match `Loc.key` exactly. */
const locKey = computed(() => byteLoc(props.address).key)

/** Background tint per kind — matches DataStructureView's kindBg sensibility but tuned for inline byte cells. */
const KIND_BG: Record<Kind, string[]> = {
  int: ['bg-blue-500/10', 'dark:bg-blue-400/15'],
  float: ['bg-amber-500/10', 'dark:bg-amber-400/15'],
  char: ['bg-purple-500/10', 'dark:bg-purple-400/15'],
  bool: ['bg-rose-500/10', 'dark:bg-rose-400/15'],
  pointer: ['bg-green-500/10', 'dark:bg-green-400/15'],
  struct: ['bg-cyan-500/10', 'dark:bg-cyan-400/15'],
  array: ['bg-orange-500/10', 'dark:bg-orange-400/15'],
}

const KIND_TEXT: Record<Kind, string[]> = {
  int: ['text-blue-700', 'dark:text-blue-300'],
  float: ['text-amber-700', 'dark:text-amber-300'],
  char: ['text-purple-700', 'dark:text-purple-300'],
  bool: ['text-rose-700', 'dark:text-rose-300'],
  pointer: ['text-green-700', 'dark:text-green-300'],
  struct: ['text-cyan-700', 'dark:text-cyan-300'],
  array: ['text-orange-700', 'dark:text-orange-300'],
}

const KIND_BORDER: Record<Kind, string[]> = {
  int: ['border-blue-400', 'dark:border-blue-500'],
  float: ['border-amber-400', 'dark:border-amber-500'],
  char: ['border-purple-400', 'dark:border-purple-500'],
  bool: ['border-rose-400', 'dark:border-rose-500'],
  pointer: ['border-green-400', 'dark:border-green-500'],
  struct: ['border-cyan-400', 'dark:border-cyan-500'],
  array: ['border-orange-400', 'dark:border-orange-500'],
}

/** The kind to colour by — only the recognised byte-cell kinds tint. */
const kind = computed<Kind | null>(() => {
  const k = props.kind
  return k != null && k in KIND_BG ? (k as Kind) : null
})

const rowClasses = computed(() => {
  const cs: string[] = []

  if (props.isDead) {
    // Freed/dead storage — wins over both typed and alive-but-untyped
    // styling below (a freed byte is still `isLive`, having been written
    // before it was freed).
    cs.push('opacity-40', 'bg-gray-100', 'dark:bg-gray-800/40')
  }
  else if (props.hasAllocation) {
    if (props.isPadding)
      cs.push('byte-cell-padding', 'bg-gray-100', 'dark:bg-gray-800/40')
    else if (kind.value)
      cs.push(...KIND_BG[kind.value])
  }
  else if (props.isLive) {
    // Alive but untyped (e.g. MIPS sw target). Neutral but clearly visible —
    // distinct from kind-coloured allocations (which use saturated tints at
    // /10–/15) and from dim-transparent (uninitialized).
    cs.push('bg-gray-300/25', 'dark:bg-gray-600/25')
  }
  else {
    cs.push('bg-transparent')
  }

  // Allocation boundary: stronger left border in the kind colour
  if (props.isBoundary && props.hasAllocation && !props.isDead && kind.value)
    cs.push('border-l-2', ...KIND_BORDER[kind.value])

  return cs
})

const hexClasses = computed(() => {
  const cs: string[] = ['font-mono', 'font-bold', 'text-sm']
  if (props.isDead) {
    cs.push('line-through', 'text-gray-400', 'dark:text-gray-600')
  }
  else if (props.hasAllocation) {
    if (props.isPadding)
      cs.push('text-gray-400', 'dark:text-gray-500')
    else if (kind.value)
      cs.push(...KIND_TEXT[kind.value])
  }
  else if (props.isLive) {
    // Mirror the typed kinds' light/dark pairing (e.g. text-blue-700/300)
    // with neutral grey so alive-untyped reads as 'active normal text'.
    cs.push('text-gray-700', 'dark:text-gray-300')
  }
  else {
    cs.push('text-gray-300', 'dark:text-gray-600')
  }
  return cs
})
</script>

<template>
  <div
    :data-loc="locKey"
    class="h-7 flex cursor-pointer items-center gap-1.5 px-1.5 transition-colors hover:brightness-95 dark:hover:brightness-110"
    :class="[rowClasses, { 'word-boundary': wordStart }]"
    @mouseenter="$emit('hover', address)"
    @mouseleave="$emit('hover', null)"
    @click="$emit('click', address)"
  >
    <span :class="hexClasses">{{ hex }}</span>
  </div>
</template>

<style scoped>
.byte-cell-padding {
  background-image: repeating-linear-gradient(
    45deg,
    transparent 0 2px,
    color-mix(in srgb, currentColor 8%, transparent) 2px 4px
  );
}

/* Word-boundary divider — an INSET shadow, not a border, so it never
   changes the cell's box geometry (ByteMapOverlay's highlight rects are
   computed from bytesPerRow × cellWidth on a uniform grid and must stay
   pixel-aligned with these cells). Same subtle gray-500/25 in both themes. */
.word-boundary {
  box-shadow: inset 1px 0 0 rgba(107, 114, 128, 0.25);
}
</style>
