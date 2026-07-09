<script setup lang="ts">
import type { PointerArrow } from '~/composables/useHoverHighlight'
import { useLocalStorage } from '@vueuse/core'
import { computed, shallowRef, useTemplateRef, watch, watchEffect } from 'vue'
import { useActiveAdapter } from '~/composables/adapters/registry'
import { resolvePointerArrow } from '~/composables/interpreter/helpers'
import { useHoverHighlight } from '~/composables/useHoverHighlight'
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

// Allocations tab + pointer-arrow affordances are the typed-value views.
// End state (Task 4): gated on `adapter.values !== null`. Until the values
// lens lands, `disassembly === null` is its exact per-adapter proxy — cpp and
// the future object-graph producer expose no disassembly, register machines
// (SPIM) do — and, unlike the always-provided cppInternals seam, it stays
// reactive to runtime language switches via the adapter shallowRef.
const hasValueViews = computed(() => adapter.value.disassembly === null)
// LE/BE toggle only for adapters whose endianness is switchable (the cpp
// arena, via the memory lens); fixed-endianness backends show a static chip.
const canToggleEndianness = computed(() => adapter.value.memory?.endianness === 'switchable')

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
// overlay's [data-address] queries to this element avoids false matches in
// KeepAlive-cached views that may still have DOM attached elsewhere.
const viewHost = useTemplateRef<HTMLElement>('view-host')

// Endianness toggle drives a live byte-swap of every scalar in the arena via
// the memory lens. Only rendered when switchable (cpp); a no-op guard keeps
// it safe if the lens or its optional setter is absent.
function toggleEndianness() {
  const mem = adapter.value.memory
  mem?.setEndianness?.(mem.currentEndianness === 'le' ? 'be' : 'le')
}

/** Enumerate arrows for every live pointer in the address space. Used by
 *  the "show all pointer arrows" toggle. */
function enumerateAllPointers(): PointerArrow[] {
  const out: PointerArrow[] = []
  for (const alloc of adapter.value.state.allocations.values()) {
    if (alloc.dead)
      continue
    // Walk the layout, emitting one arrow per pointer-typed scalar.
    const visit = (nodeBase: number, node: import('~/composables/interpreter/layout').LayoutNode) => {
      if (node.kind === 'scalar') {
        if (typeof node.type === 'object' && node.type.type === 'pointer') {
          try {
            const target = adapter.value.query.readScalar(nodeBase, node.type) as number
            out.push({ source: nodeBase, sourceSize: node.size, target })
          }
          catch {}
        }
        return
      }
      if (node.kind === 'array') {
        for (let i = 0; i < node.length; i++)
          visit(nodeBase + i * node.stride, node.element)
        return
      }
      // struct
      for (const f of node.fields)
        visit(nodeBase + f.offset, f.node)
    }
    visit(alloc.base, alloc.layout)
  }
  return out
}

const pinnedArrows = computed<PointerArrow[]>(() => {
  // eslint-disable-next-line ts/no-unused-expressions
  adapter.value.version.value
  if (!pinnedGateOpen.value)
    return []
  // Prefer the precise byte (lets struct field pointers pin) and fall back
  // to the allocation-level selection for Allocations-view clicks.
  const candidates: number[] = []
  if (props.selectedByteAddress !== null && props.selectedByteAddress !== undefined)
    candidates.push(props.selectedByteAddress)
  if (props.selectedAddress !== null && props.selectedAddress !== undefined)
    candidates.push(props.selectedAddress)
  for (const c of candidates) {
    const pinned = resolvePointerArrow(adapter.value.query, c)
    if (pinned)
      return [pinned]
  }
  return []
})

const ambientArrows = computed<PointerArrow[]>(() => {
  // eslint-disable-next-line ts/no-unused-expressions
  adapter.value.version.value
  return showAllArrows.value ? enumerateAllPointers() : []
})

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
      <button
        v-if="hasValueViews"
        type="button"
        class="cursor-pointer border border-transparent rounded bg-transparent px-2.5 py-0.5 text-inherit transition-opacity"
        :class="mode === 'allocation' ? 'bg-gray-500/10 font-semibold opacity-100' : 'opacity-60 hover:opacity-85'"
        title="Allocations view — structured by struct/array/variable"
        @click="mode = 'allocation'"
      >
        Allocations
      </button>
      <button
        v-if="hasValueViews"
        type="button"
        class="cursor-pointer border border-transparent rounded bg-transparent px-2.5 py-0.5 text-inherit transition-opacity"
        :class="mode === 'byte' ? 'bg-gray-500/10 font-semibold opacity-100' : 'opacity-60 hover:opacity-85'"
        title="Byte view — raw bytes with type/padding hover details (CompArch view)"
        @click="mode = 'byte'"
      >
        Bytes
      </button>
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
           jump between languages. -->
      <span
        v-else-if="mode === 'byte'"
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
        @click="showAllArrows = !showAllArrows"
      >
        arrows
      </button>
    </div>
    <div ref="view-host" class="relative min-h-0 flex-1 overflow-auto overscroll-none">
      <!-- KeepAlive caches both views across toggles so ByteMap's
           useElementSize measurements (and scroll position, virtual-list
           state, etc.) survive a switch away and back — no re-measure
           flash on repeat switches. -->
      <KeepAlive>
        <AllocationMap
          v-if="mode === 'allocation'"
          :changed-addresses="changedAddresses ?? new Set()"
          :statement-lhs-addresses="statementLhsAddresses"
          :statement-rhs-addresses="statementRhsAddresses"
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
           getBoundingClientRect() on [data-address] anchors to draw arrows
           between memory chunks; pointer-events-none so clicks pass through. -->
      <ArrowOverlay :host="viewHost" />
    </div>
  </div>
</template>
