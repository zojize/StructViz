<script setup lang="ts">
import type { Loc } from '~/language-support/contract/values'
import { Pane } from 'splitpanes'
import { computed, nextTick, shallowRef, useTemplateRef, watch } from 'vue'
import PaneSplit from '~/components/PaneSplit.vue'
import { useHoverHighlight } from '~/composables/useHoverHighlight'
import { byteLoc } from '~/language-support/contract/values'
import { useActiveAdapter } from '~/language-support/injection'
import { resolvePointerArrow } from '~/visualization/values'
// resolvePointerArrow now consumes the values lens (via at() + arrowOf).
import ByteColumn from './ByteColumn.vue'
import RegisterPanel from './RegisterPanel.vue'

const props = defineProps<{
  changedBytes?: Set<number>
  statementLhsAddresses?: ReadonlySet<number>
  statementRhsAddresses?: ReadonlySet<number>
  selectedAddress?: number | null
}>()

const emit = defineEmits<{
  selectCell: [address: number]
}>()

const hover = useHoverHighlight()
const adapter = useActiveAdapter()

/** Memory regions drive the byte view layout: one column per region. The
 *  hardcoded stack/heap split is gone — adapters now declare their own
 *  shape. cpp declares two regions to preserve the
 *  pre-region UI; JsSpim declares data + stack windows plus auto-detected
 *  non-zero clusters.
 *
 *  Visibility model: every region is closable. Closed regions appear in
 *  the "jump to" dropdown above the byte view; selecting one re-opens it.
 *  Auto-allocated regions start closed; pre-declared regions start open.
 */
const allRegions = computed(() => adapter.value.memory?.regions ?? [])
/** Region ids the user has explicitly closed (declared) or hasn't yet
 *  opened (auto). Persists across reactivity-induced re-renders so we
 *  don't flicker on each step. */
const hiddenIds = shallowRef(new Set<string>())
/** Regions ever seen — used to seed `hiddenIds` with new auto regions
 *  the first time they appear, so they default to hidden. */
const seenIds = shallowRef(new Set<string>())

watch(allRegions, (regions) => {
  const seen = seenIds.value
  const hidden = hiddenIds.value
  let nextSeen: Set<string> | null = null
  let nextHidden: Set<string> | null = null
  for (const r of regions) {
    if (seen.has(r.id))
      continue
    nextSeen ??= new Set(seen)
    nextSeen.add(r.id)
    if (r.auto) {
      nextHidden ??= new Set(hidden)
      nextHidden.add(r.id)
    }
  }
  if (nextSeen)
    seenIds.value = nextSeen
  if (nextHidden)
    hiddenIds.value = nextHidden
}, { immediate: true })

const visibleRegions = computed(() =>
  allRegions.value.filter(r => !hiddenIds.value.has(r.id)),
)
const dropdownRegions = computed(() =>
  allRegions.value.filter(r => hiddenIds.value.has(r.id)),
)

const columnRefs = useTemplateRef<InstanceType<typeof ByteColumn>[]>('column-refs')

// A reopened column can mount between two existing panes. Template refs
// follow mount order, which need not match the visible region order.
function columnFor(id: string) {
  return columnRefs.value?.find(column => column.regionId === id)
}

/** Map of region id → initial scroll address. Read by ByteColumn on mount
 *  so the user lands on the non-zero content rather than empty padding. */
const initialScrollByRegionId = shallowRef<Record<string, number>>({})

/** Open a closed region as a column. The promoted column reads
 *  `initialScrollByRegionId` to know where to scroll on mount — auto
 *  regions land on their firstContentAddress. */
function openRegion(id: string) {
  const region = allRegions.value.find(r => r.id === id)
  if (!region)
    return
  if (region.firstContentAddress != null) {
    initialScrollByRegionId.value = {
      ...initialScrollByRegionId.value,
      [id]: region.firstContentAddress,
    }
  }
  const next = new Set(hiddenIds.value)
  next.delete(id)
  hiddenIds.value = next
}

function closeRegion(id: string) {
  hiddenIds.value = new Set([...hiddenIds.value, id])
}

function onJumpDropdown(e: Event) {
  const select = e.target as HTMLSelectElement
  const id = select.value
  if (!id)
    return
  openRegion(id)
  select.value = ''
}

/** Resolve a byte address to its owning allocation's root loc, or the byte's
 *  own loc if unallocated. Padding bytes inside a struct resolve to the
 *  struct's base (the leaf's root) so the DS view lights up the enclosing
 *  node rather than a stray byte. MIPS (no values lens) always falls back to
 *  the raw byte loc. */
function resolveForHover(addr: number): Loc {
  return adapter.value.values?.at(addr)?.root.loc ?? byteLoc(addr)
}

function syncPointerArrow(addr: number): void {
  hover.setPointerArrow(resolvePointerArrow(adapter.value.values, addr))
}

function onColumnHover(regionId: string, addr: number | null) {
  if (addr === null) {
    hover.setHover(null, null)
    return
  }
  hover.setHover(resolveForHover(addr), `byte-${regionId}`)
  syncPointerArrow(addr)
}

function onClick(addr: number) {
  emit('selectCell', addr)
}

const changed = computed(() => props.changedBytes ?? new Set<number>())
const lhsSet = computed<ReadonlySet<number>>(() => props.statementLhsAddresses ?? new Set<number>())
const rhsSet = computed<ReadonlySet<number>>(() => props.statementRhsAddresses ?? new Set<number>())
const selected = computed<number | null>(() => props.selectedAddress ?? null)

// ---- Drag tracking (shared across all columns) ----
const isDragging = shallowRef(false)
function onSplitStart() {
  isDragging.value = true
}
function onSplitEnd() {
  isDragging.value = false
}

// ---- Register column ----
/** Whether the active adapter exposes a register lens (drives the register
 *  pane; currently MIPS only). */
const hasRegisters = computed(() => adapter.value.registers !== null)

/** Open (if hidden) and scroll the column whose region contains `addr`.
 *  Wired to RegisterPanel's `jumpTo` — clicking a register that holds a
 *  pointer into memory reveals the pointee. Inert when no region contains
 *  the address (e.g. `$sp` before the stack region exists). */
function jumpToAddress(addr: number) {
  const region = allRegions.value.find(r => addr >= r.base && addr < r.base + r.size)
  if (!region)
    return
  if (hiddenIds.value.has(region.id))
    openRegion(region.id)
  nextTick(() => columnFor(region.id)?.scrollToAddress(addr))
}

// ---- Scroll-to-pointer-target ----
// When the user hovers a pointer, scroll the column whose region contains
// the target into view at that row. Geometry needs a byte-backed target —
// addressless locs (object producers) have no row to scroll to, so skip.
// Skip too if the user is hovering THAT column already (cursor anchor;
// don't yank context).
watch(() => hover.pointerArrow.value?.target.address, (target) => {
  if (target == null)
    return
  const src = hover.source.value
  for (const region of visibleRegions.value) {
    if (target < region.base || target >= region.base + region.size)
      continue
    if (src === `byte-${region.id}`)
      return
    columnFor(region.id)?.scrollToAddress(target)
    return
  }
})
</script>

<template>
  <div class="h-full flex flex-col overflow-hidden p-2">
    <!-- Hidden regions appear in this dropdown — both auto-allocated
         clusters (default-hidden) and any pre-declared regions the user
         has closed. Selecting an entry re-opens it as a column. -->
    <div v-if="dropdownRegions.length > 0" class="mb-1.5 flex items-center gap-1.5 text-[10px]">
      <span class="text-gray-500 dark:text-gray-400">jump to</span>
      <select
        data-testid="region-jump"
        class="border border-gray-300 rounded bg-transparent px-1.5 py-0.5 font-mono dark:border-gray-700"
        @change="onJumpDropdown"
      >
        <option value="">
          —
        </option>
        <option v-for="r in dropdownRegions" :key="r.id" :value="r.id">
          {{ r.label }} (0x{{ r.base.toString(16) }} +{{ r.size }})
        </option>
      </select>
    </div>

    <PaneSplit :label="visibleRegions.map(region => `${region.label} width`)" class="min-h-0 flex-1" @resize="onSplitStart" @resized="onSplitEnd">
      <Pane
        v-for="region in visibleRegions"
        :key="region.id"
        :min-size="15"
        class="min-h-0 flex flex-col"
      >
        <ByteColumn
          ref="column-refs"
          :region="region"
          :selected="selected"
          :changed="changed"
          :lhs="lhsSet"
          :rhs="rhsSet"
          :is-dragging="isDragging"
          :initial-scroll-address="initialScrollByRegionId[region.id]"
          @hover="addr => onColumnHover(region.id, addr)"
          @click="onClick"
          @close="closeRegion(region.id)"
        />
      </Pane>

      <!-- Registers column — only when the active language declares a
           register file (currently MIPS only). Sits next to memory because
           registers commonly hold pointers into it. -->
      <Pane
        v-if="hasRegisters"
        :size="30"
        :min-size="15"
        data-testid="register-panel"
        class="register-panel min-h-0 flex flex-col border border-gray-200 rounded-lg dark:border-gray-800"
      >
        <RegisterPanel @jump-to="jumpToAddress" />
      </Pane>
    </PaneSplit>
  </div>
</template>
