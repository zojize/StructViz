<script setup lang="ts">
import type { PointerArrow } from '~/composables/useHoverHighlight'
import { useLocalStorage } from '@vueuse/core'
import { computed, shallowRef, useId, useTemplateRef, watch, watchEffect } from 'vue'
import { navigateTabs } from '~/components/tabNavigation'
import { useHoverHighlight } from '~/composables/useHoverHighlight'
import { byteLoc } from '~/language-support/contract/values'
import { useActiveAdapter } from '~/language-support/injection'
import { arrowOf, resolvePointerArrow } from '~/visualization/values'
import AllocationMap from './AllocationMap.vue'
import ArrowOverlay from './ArrowOverlay.vue'
import ByteMap from './ByteMap.vue'

const props = defineProps<{
  changedAddresses?: ReadonlySet<number>
  changedBytes?: Set<number>
  statementLhsAddresses?: ReadonlySet<number>
  statementRhsAddresses?: ReadonlySet<number>
  selectedAddress?: number | null
  /** Precise byte clicked in Bytes view — lets a struct field pointer pin
   *  its arrow even though the owning selection is the whole struct. */
  selectedByteAddress?: number | null
}>()

const emit = defineEmits<{
  selectCell: [address: number]
  selectByteCell: [address: number]
}>()

const hover = useHoverHighlight()
const adapter = useActiveAdapter()

// Allocations tab + pointer-arrow affordances are the typed-value views —
// gated directly on the values lens (design §5 per-view binding table). cpp
// and the future object-graph producer expose it; register machines (SPIM)
// don't. Reactive to runtime language switches via the adapter shallowRef.
const hasValueViews = computed(() => adapter.value.values !== null)
// LE/BE toggle only for adapters whose endianness is switchable (the cpp
// arena, via the memory lens); fixed-endianness backends show a static chip.
const canToggleEndianness = computed(() => adapter.value.memory?.endianness === 'switchable')
const id = useId()
const tabs = [
  { value: 'allocation', label: 'Allocations', title: 'Allocations view — structured by struct/array/variable' },
  { value: 'byte', label: 'Bytes', title: 'Byte view — raw bytes with type/padding hover details (CompArch view)' },
] as const

// Persist view preference across sessions. When the adapter has no typed
// value views (register machines) the stored preference is ignored and
// writes are blocked, so toggling between languages keeps the cpp mode
// without the MIPS visit clobbering it.
const modeStorage = useLocalStorage<'allocation' | 'byte'>('viz-list.memory-map-mode', 'allocation')
const mode = computed<'allocation' | 'byte'>({
  get: () => hasValueViews.value ? modeStorage.value : 'byte',
  set: (v) => {
    if (hasValueViews.value)
      modeStorage.value = v
  },
})
const showAllArrows = useLocalStorage('viz-list.show-all-pointer-arrows', false)

// Pinned arrows come from `selectedAddress` which is owned by the parent and
// outlives a view toggle. Gate their visibility through a local flag so a
// view switch dismisses the pinned arrow without closing the detail panel;
// the flag re-arms as soon as the user picks a new allocation.
//
// Also drop the hover-arrow on the way out — the cursor is moving to a tab
// button, not to an anchor in the next view, so the arrow it produced is
// semantically stale. We only clear `pointerArrow`, not the whole hover
// store, so the DS view's cross-highlighting stays intact.
//
// The two selection watchers are passed as separate getter sources rather
// than a single `() => [a, b]` getter — the latter returns a fresh array
// each tick, which Vue compares by reference and fires on every reactive
// update, constantly re-opening the gate and reviving stale pinned arrows.
const pinnedGateOpen = shallowRef(true)
watch(mode, () => {
  hover.setPointerArrow(null)
  pinnedGateOpen.value = false
})
watch(
  [() => props.selectedAddress, () => props.selectedByteAddress],
  () => { pinnedGateOpen.value = true },
)

// Host container for the absolutely-positioned ArrowOverlay. Scoping the
// overlay's [data-loc] queries to this element avoids false matches in
// KeepAlive-cached views that may still have DOM attached elsewhere.
const viewHost = useTemplateRef<HTMLElement>('view-host')

// Endianness toggle drives a live byte-swap of every scalar in the arena via
// the memory lens. Only rendered when switchable (cpp); a no-op guard keeps
// it safe if the lens or its optional setter is absent.
function toggleEndianness() {
  const mem = adapter.value.memory
  mem?.setEndianness?.(mem.currentEndianness === 'le' ? 'be' : 'le')
}

/** Every live pointer edge → glue arrow, for the "show all pointer arrows"
 *  toggle. The values lens's `pointers()` already excludes NULL pointers
 *  (ambient arrows never drew NULL anyway) and self-taps the version. */
function enumerateAllPointers(): PointerArrow[] {
  const lens = adapter.value.values
  if (!lens)
    return []
  const out: PointerArrow[] = []
  for (const edge of lens.pointers()) {
    const arrow = arrowOf(edge.from)
    if (arrow)
      out.push(arrow)
  }
  return out
}

const pinnedArrows = computed<PointerArrow[]>(() => {
  if (!pinnedGateOpen.value)
    return []
  // Prefer the precise byte (lets struct field pointers pin) and fall back
  // to the allocation-level selection for Allocations-view clicks. The
  // selection state is numeric (byte-view concept); it enters the glue as a
  // Loc via byteLoc (design §4).
  const candidates: number[] = []
  if (props.selectedByteAddress !== null && props.selectedByteAddress !== undefined)
    candidates.push(props.selectedByteAddress)
  if (props.selectedAddress !== null && props.selectedAddress !== undefined)
    candidates.push(props.selectedAddress)
  for (const c of candidates) {
    const pinned = resolvePointerArrow(adapter.value.values, byteLoc(c))
    if (pinned)
      return [pinned]
  }
  return []
})

const ambientArrows = computed<PointerArrow[]>(() =>
  showAllArrows.value ? enumerateAllPointers() : [],
)

// Publish pinned + ambient into the hover store so descendants (AddressLink
// underline, ArrowOverlay) can read them via the same injection the rest of
// the hover state flows through. Hover arrow still lives on pointerArrow.
watchEffect(() => hover.setPinnedArrows(pinnedArrows.value))
watchEffect(() => hover.setAmbientArrows(ambientArrows.value))
</script>

<template>
  <div class="h-full min-h-0 flex flex-col">
    <div class="flex items-center gap-1 border-b border-gray-200/60 px-2 py-1 text-xs dark:border-gray-700/60">
      <!-- Tab buttons carry a transparent border so their box matches the
           adjacent LE/BE toggle (which has a 1px border) — prevents a 2px
           height jump in the toolbar when switching to Bytes mode. -->
      <div
        v-if="hasValueViews" role="tablist" aria-label="Memory view"
        class="flex items-center gap-1" @keydown="navigateTabs"
      >
        <button
          v-for="tab in tabs" :id="`${id}-${tab.value}`" :key="tab.value"
          type="button" role="tab"
          :aria-selected="mode === tab.value"
          :aria-controls="`${id}-panel`"
          :tabindex="mode === tab.value ? 0 : -1"
          class="cursor-pointer border border-transparent rounded bg-transparent px-2.5 py-0.5 text-inherit transition-opacity"
          :class="mode === tab.value ? 'bg-gray-500/10 font-semibold opacity-100' : 'opacity-60 hover:opacity-85'"
          :title="tab.title"
          @click="mode = tab.value"
        >
          {{ tab.label }}
        </button>
      </div>
      <!-- Padding to push the toggle buttons to the right -->
      <div class="flex-1" />
      <!-- Endianness toggle — only shown in Bytes mode, and only when the
           memory lens reports switchable endianness (the cpp arena). Fixed-
           endianness backends (SPIM: little-endian) can't byte-swap. -->
      <button
        v-if="mode === 'byte' && canToggleEndianness"
        type="button"
        class="cursor-pointer border border-gray-500/25 rounded bg-transparent px-2 py-0.5 text-[0.7rem] text-inherit tracking-wider font-mono hover:bg-gray-500/12"
        :title="`Switch to ${adapter.memory?.currentEndianness === 'le' ? 'big' : 'little'}-endian (live byte-swaps every scalar)`"
        @click="toggleEndianness"
      >
        {{ adapter.memory?.currentEndianness === 'le' ? 'LE' : 'BE' }}
      </button>
      <!-- Fixed-endianness backends: non-interactive chip with the same
           visual footprint as the real toggle above, so the toolbar doesn't
           jump between languages. Only when the producer HAS a byte view — an
           addressless producer (JS) has no endianness to chip (and normally
           doesn't mount this pane at all). -->
      <span
        v-else-if="mode === 'byte' && adapter.memory"
        class="cursor-default border border-gray-500/25 rounded bg-transparent px-2 py-0.5 text-[0.7rem] text-inherit tracking-wider font-mono"
        title="SPIM memory is little-endian (fixed)"
      >
        {{ (adapter.memory?.currentEndianness ?? 'le').toUpperCase() }}
      </span>
      <!-- Toggle: draw every live pointer's arrow permanently. Independent of
           hover/selection; "primary" arrows still render on top in blue.
           Pointer enumeration (enumerateAllPointers) walks the adapter's live
           allocations, an allocation-based concept — register machines never
           populate them, so the toggle would be a no-op there. Hidden when the
           adapter has no typed value views; register→memory arrows are a
           designed follow-up (hover arrows from the register panel). -->
      <button
        v-if="hasValueViews"
        type="button"
        class="cursor-pointer border border-gray-500/25 rounded bg-transparent px-2 py-0.5 text-[0.7rem] text-inherit tracking-wider font-mono transition-colors hover:bg-gray-500/12"
        :class="showAllArrows ? 'bg-blue-500/10 text-blue-600 dark:text-blue-300' : ''"
        :title="showAllArrows ? 'Hide all pointer arrows' : 'Show all pointer arrows'"
        aria-label="Show all pointer arrows"
        :aria-pressed="showAllArrows"
        @click="showAllArrows = !showAllArrows"
      >
        arrows
      </button>
    </div>
    <div
      :id="`${id}-panel`" ref="view-host"
      :role="hasValueViews ? 'tabpanel' : undefined"
      :aria-labelledby="hasValueViews ? `${id}-${mode}` : undefined"
      class="relative min-h-0 flex-1 overflow-auto overscroll-none"
    >
      <!-- KeepAlive caches both views across toggles so ByteMap's
           useElementSize measurements (and scroll position, virtual-list
           state, etc.) survive a switch away and back — no re-measure
           flash on repeat switches. -->
      <KeepAlive>
        <AllocationMap
          v-if="mode === 'allocation'"
          :changed-addresses="changedAddresses ?? new Set()"
          :selected-address="selectedAddress"
          @select-cell="emit('selectCell', $event)"
        />
        <!-- Byte view rings the precise clicked byte when one exists (SPIM
             bytes have no owning allocation; the overlay draws a loose
             1-byte ring), falling back to the allocation-level selection
             for Allocations-view clicks. -->
        <ByteMap
          v-else
          :changed-bytes="changedBytes ?? (changedAddresses as Set<number> | undefined) ?? new Set()"
          :statement-lhs-addresses="statementLhsAddresses"
          :statement-rhs-addresses="statementRhsAddresses"
          :selected-address="selectedByteAddress ?? selectedAddress"
          @select-cell="emit('selectByteCell', $event)"
        />
      </KeepAlive>
      <!-- Sibling overlay spans the same box as the view and uses
           getBoundingClientRect() on [data-loc] anchors to draw arrows
           between memory chunks; pointer-events-none so clicks pass through. -->
      <ArrowOverlay :host="viewHost" />
    </div>
  </div>
</template>
