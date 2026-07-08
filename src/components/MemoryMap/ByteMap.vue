<script setup lang="ts">
import { Pane, Splitpanes } from 'splitpanes'
import { computed, shallowRef, useTemplateRef, watch } from 'vue'
import { useActiveAdapter } from '~/composables/adapters/registry'
import { resolvePointerArrow } from '~/composables/interpreter/helpers'
import { useHoverHighlight } from '~/composables/useHoverHighlight'
import { useStepHighlights } from '~/composables/useStepHighlights'
import ByteColumn from './ByteColumn.vue'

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

/** Source line / halted come from the adapter contract directly so the
 *  host doesn't have to language-branch and pass them as props. Stdout
 *  lives in the integrated Terminal pane. */
const currentLine = computed(() => adapter.value.state.currentLocation?.line)
const halted = computed(() => adapter.value.state.halted)

/** PC chip shown in the registers column header — hex-formatted, null when
 *  the active language has no PC concept (cpp) or execution hasn't started. */
const pcHex = computed(() => {
  // eslint-disable-next-line ts/no-unused-expressions
  adapter.value.version.value
  const p = adapter.value.state.pc
  return p === null ? null : `0x${(p >>> 0).toString(16).padStart(8, '0')}`
})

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
const allRegions = computed(() => adapter.value.state.memoryRegions)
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

const columnRefs = useTemplateRef<Array<{ scrollToAddress: (a: number) => void }>>('column-refs')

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

/** Resolve a byte address to its owning allocation's base, or the byte itself
 *  if unallocated. Padding bytes inside a struct resolve to the struct's base
 *  so the DS view lights up the enclosing node rather than a stray byte. */
function resolveForHover(addr: number): number {
  const alloc = adapter.value.query.findAllocation(addr)
  return alloc ? alloc.base : addr
}

function syncPointerArrow(addr: number): void {
  hover.setPointerArrow(resolvePointerArrow(adapter.value.query, addr))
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
/** Whether the active language has a register file (declared via the
 *  adapter contract — non-empty registerNames). */
const hasRegisters = computed(() => adapter.value.state.registerNames.length > 0)

/** Reads/writes touched by the most recent instruction — sourced from the
 *  adapter's event stream. */
const { lastStepRegisters } = useStepHighlights()

const registerRows = computed(() => {
  void adapter.value.version.value
  const names = adapter.value.state.registerNames
  if (!names.length)
    return []
  const { reads, writes } = lastStepRegisters.value
  return names.map((name) => {
    const v = adapter.value.query.readRegister(name)
    return {
      name,
      hex: `0x${(v >>> 0).toString(16).padStart(8, '0')}`,
      dec: v.toString(10),
      read: reads.has(name),
      written: writes.has(name),
    }
  })
})

// ---- Scroll-to-pointer-target ----
// When the user hovers a pointer, scroll the column whose region contains
// the target into view at that row. Skip if the user is hovering THAT
// column already (cursor anchor; don't yank context).
watch(() => hover.pointerArrow.value?.target, (target) => {
  if (target == null || target <= 0)
    return
  const src = hover.source.value
  for (let i = 0; i < visibleRegions.value.length; i++) {
    const region = visibleRegions.value[i]
    if (target < region.base || target >= region.base + region.size)
      continue
    if (src === `byte-${region.id}`)
      return
    columnRefs.value?.[i]?.scrollToAddress(target)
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

    <Splitpanes class="min-h-0 flex-1" @resize="onSplitStart" @resized="onSplitEnd">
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
        <div class="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-gray-200 rounded-t-lg bg-gray-50 px-2 py-1.5 dark:border-gray-700 dark:bg-gray-900">
          <span class="text-[10px] text-gray-500 font-semibold tracking-wide uppercase dark:text-gray-400">
            Registers
          </span>
          <div v-if="pcHex !== null" class="flex items-center gap-1.5 text-[10px] text-gray-600 font-mono dark:text-gray-400">
            <span>PC={{ pcHex }}<span v-if="currentLine !== undefined" class="text-gray-400 dark:text-gray-500"> · L{{ currentLine }}</span></span>
            <span v-if="halted" class="rounded bg-gray-200 px-1.5 py-0.5 text-[9px] text-gray-600 tracking-wide uppercase dark:bg-gray-700 dark:text-gray-300">halted</span>
          </div>
        </div>

        <div class="scrollbar-hidden min-h-0 flex-1 overflow-y-auto px-2 py-1">
          <table class="w-full text-[11px] font-mono">
            <thead>
              <tr class="text-left text-gray-500 dark:text-gray-400">
                <th class="py-0.5">
                  Name
                </th>
                <th class="py-0.5">
                  Hex
                </th>
                <th class="py-0.5 text-right">
                  Dec
                </th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="r in registerRows"
                :key="r.name"
                :data-testid="`register-row-${r.name}`"
                :data-access="r.written ? 'write' : (r.read ? 'read' : '')"
                class="border-t border-gray-200/50 text-gray-700 transition-colors dark:border-gray-800/50 dark:text-gray-300"
                :class="[
                  r.written ? 'bg-blue-500/15 dark:bg-blue-500/20' : '',
                  !r.written && r.read ? 'bg-green-500/10 dark:bg-green-500/15' : '',
                ]"
              >
                <td class="py-0.5">
                  {{ r.name }}
                </td>
                <td class="py-0.5">
                  {{ r.hex }}
                </td>
                <td class="py-0.5 text-right">
                  {{ r.dec }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </Pane>
    </Splitpanes>
  </div>
</template>
