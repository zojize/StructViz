<script setup lang="ts">
import type { Loc, ValueNode } from '~/composables/adapters/values'
import { Pane, Splitpanes } from 'splitpanes'
import { computed, useTemplateRef, watch } from 'vue'
import AddressLink from '~/components/AddressLink.vue'
import DSValue from '~/components/DSValue.vue'
import MemoryCell from '~/components/MemoryCell.vue'
import { useActiveAdapter } from '~/composables/adapters/registry'
import { byteLoc } from '~/composables/adapters/values'
import { formatLoc } from '~/composables/interpreter/helpers'
import { NULL_ADDRESS } from '~/composables/interpreter/types'
import { useHoverHighlight } from '~/composables/useHoverHighlight'

const props = defineProps<{
  changedAddresses: ReadonlySet<number>
  /** Addresses involved in the current statement: LHS (write targets) */
  statementLhsAddresses?: ReadonlySet<number>
  /** Addresses involved in the current statement: RHS (read sources) */
  statementRhsAddresses?: ReadonlySet<number>
  /** Currently selected cell address (for selected state styling) */
  selectedAddress?: number | null
}>()

const emit = defineEmits<{
  selectCell: [address: number]
}>()

const adapter = useActiveAdapter()
const hover = useHoverHighlight()

// Top-level value roots from the values lens. The stack column shows non-heap
// roots (in-scope locals, dimmed caller frames, and globals); the heap column
// shows anonymous heap allocations. Sub-allocations, dead allocations, and
// NULL are already excluded by the lens.
const roots = computed(() => adapter.value.values?.roots() ?? [])
const stackRoots = computed(() => roots.value.filter(r => r.scope !== 'heap'))
const heapRoots = computed(() => roots.value.filter(r => r.scope === 'heap'))
const stackAllocCount = computed(() => stackRoots.value.length)
const heapAllocCount = computed(() => heapRoots.value.length)

interface FieldRow { key: string, name: string, node: ValueNode }

/** Struct fields as flat rows for inline rendering: array fields explode to
 *  one row per element (n-d arrays recurse with subscript prefixes); padding
 *  is excluded (the byte view owns padding display). */
function structFieldRows(structNode: ValueNode): FieldRow[] {
  const rows: FieldRow[] = []
  function flatten(prefix: string, arrayNode: ValueNode) {
    for (const el of arrayNode.children()) {
      if (el.kind === 'array')
        flatten(prefix + el.label, el)
      else
        rows.push({ key: el.loc.key, name: prefix + el.label, node: el })
    }
  }
  for (const child of structNode.children()) {
    if (child.kind === 'padding')
      continue
    if (child.kind === 'array') {
      flatten(child.label, child)
      continue
    }
    rows.push({ key: child.loc.key, name: child.label, node: child })
  }
  return rows
}

/** Pointer target loc (byte-NULL when the pointer view is unreadable). */
function targetOf(n: ValueNode): Loc {
  return n.pointer?.target ?? byteLoc(NULL_ADDRESS)
}

function isFieldHighlighted(fieldLoc: Loc): boolean {
  return hover.fieldLoc.value?.key === fieldLoc.key
}

/** Whether this cell is being hovered from DS view or pointer hover */
function isHoverTarget(loc: Loc): boolean {
  return hover.loc.value?.key === loc.key
}

/** The allocation root key that currently holds an arrow's tail / head, if
 *  any. Used to tint cards violet (source) or amber (target) when an arrow
 *  is associated with them — matches the byte-level coloring in
 *  ByteMapOverlay. `at()` self-taps the adapter version, so these track
 *  reactivity. */
const arrowSourceAllocKey = computed<string | null>(() => {
  const a = hover.pointerArrow.value
  if (!a)
    return null
  return adapter.value.values?.at(a.source)?.root.loc.key ?? null
})
const arrowTargetAllocKey = computed<string | null>(() => {
  const a = hover.pointerArrow.value
  if (!a)
    return null
  return adapter.value.values?.at(a.target)?.root.loc.key ?? null
})
function isArrowSourceCard(loc: Loc): boolean {
  return arrowSourceAllocKey.value === loc.key
}
function isArrowTargetCard(loc: Loc): boolean {
  return arrowTargetAllocKey.value === loc.key
}

/** Selection stays numeric (byte-view selection state); null-address locs
 *  never match. */
function isSelected(loc: Loc): boolean {
  return loc.address !== null && props.selectedAddress === loc.address
}

function isChanged(loc: Loc): boolean {
  return loc.address !== null && props.changedAddresses.has(loc.address)
}

/** Whether this cell has a code execution highlight (LHS/RHS/changed) */
function hasCodeHighlight(loc: Loc): boolean {
  return isStatementLhs(loc) || isStatementRhs(loc) || isChanged(loc)
}

/** Intensity 2: hover overlaps with existing code execution highlight */
function isHoverBoosted(loc: Loc): boolean {
  if (isSelected(loc))
    return false
  return isHoverTarget(loc) && hasCodeHighlight(loc)
}

function handleHoverPointerStack(loc: Loc | null) {
  hover.setHover(loc, 'stack')
}

function handleHoverPointerHeap(target: Loc | null, source?: Loc) {
  hover.setHover(target, 'heap')
  if (source !== undefined)
    handleHoverPointerLink(target, source)
}

/** Called when an AddressLink (pointer value display) is hovered; `source`
 *  is the loc of the pointer field/variable itself, `target` is the
 *  current pointed-to loc. We push both into the hover store so the
 *  ArrowOverlay can draw an arrow between them. */
function handleHoverPointerLink(target: Loc | null, source: Loc) {
  if (target === null || target.address === NULL_ADDRESS) {
    hover.setPointerArrow(null)
    return
  }
  hover.setPointerArrow({ source, sourceSize: 4, target })
}

/** Pointer-link click navigates the byte-view selection — numeric state, so
 *  only byte-backed non-NULL targets select. */
function handleClickPointer(loc: Loc) {
  if (loc.address !== null && loc.address !== NULL_ADDRESS)
    emit('selectCell', loc.address)
}

function isStatementLhs(loc: Loc): boolean {
  return loc.address !== null && !!props.statementLhsAddresses?.has(loc.address)
}

function isStatementRhs(loc: Loc): boolean {
  return loc.address !== null && !!props.statementRhsAddresses?.has(loc.address)
}

// Scroll highlighted cell into view
const containerRef = useTemplateRef('memory-map-container')

/** Which column (if any) contains this loc — used to suppress same-column
 *  scroll when the hover originated here. */
function columnOf(loc: Loc): 'stack' | 'heap' | null {
  const scope = adapter.value.values?.at(loc)?.root.scope
  if (!scope)
    return null
  return scope === 'heap' ? 'heap' : 'stack'
}

watch(hover.loc, (loc) => {
  if (loc === null || loc.address === NULL_ADDRESS || !containerRef.value)
    return
  // Suppress self-column scroll: if hover originated in this column's
  // AllocationMap, don't chase the pointer with auto-scroll.
  const src = hover.source.value
  if ((src === 'stack' || src === 'heap') && src === columnOf(loc))
    return
  const el = containerRef.value.querySelector(`[data-loc="${loc.key}"]`)
  el?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
})

watch(hover.fieldLoc, (loc) => {
  if (loc === null || !containerRef.value)
    return
  const el = containerRef.value.querySelector(`[data-field-address="${loc.key}"]`)
  el?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
})
</script>

<template>
  <div ref="memory-map-container" data-testid="memory-map" class="h-full overflow-hidden p-2">
    <!-- Splitpane-wrapped stack / heap columns — mirrors the ByteMap layout
         so both views have the same draggable divider and column gutter. -->
    <Splitpanes class="h-full">
      <!-- Stack column -->
      <Pane :size="50" :min-size="15" data-testid="stack-column" class="min-h-0 flex flex-col border border-gray-200 rounded-lg dark:border-gray-800">
        <!-- Sticky header -->
        <div class="sticky top-0 z-10 flex items-center justify-between border-b border-gray-200 rounded-t-lg bg-gray-50 px-2 py-1.5 dark:border-gray-700 dark:bg-gray-900">
          <span
            class="text-[10px] text-gray-500 font-semibold tracking-wide uppercase dark:text-gray-400"
            title="Abstract-machine view: every local has an address, like -O0 or a debugger. Optimizing compilers may keep these values in registers — open a MIPS template to see that level."
          >Stack</span>
          <span class="rounded bg-blue-100 px-1.5 py-0.5 text-[10px] text-blue-700 dark:bg-blue-900/60 dark:text-blue-300">
            {{ stackAllocCount }} {{ stackAllocCount === 1 ? 'allocation' : 'allocations' }}
          </span>
        </div>
        <!-- Scrollable body -->
        <div data-overlay-clip-region class="scrollbar-hidden relative min-h-0 flex flex-1 flex-col gap-1.5 overflow-y-auto overscroll-none p-1.5">
          <TransitionGroup name="stack-cell">
            <!-- pointerenter's setHover is deliberately NOT gated on scope:
                 cross-view address highlighting is truthful for any live row (the
                 address exists regardless of lexical scope), while the EDITOR
                 variable highlight stays in-scope-only via the values lens's
                 root.varName resolution. -->
            <div
              v-for="node in stackRoots"
              :key="node.loc.key"
              :data-loc="node.loc.key"
              data-anchor-edge="left"
              :data-testid="`stack-entry-${node.loc.address}`"
              class="cursor-pointer border border-l-3 border-gray-200 rounded-md bg-white font-mono shadow-sm transition-all duration-200 dark:border-gray-700 dark:bg-gray-900"
              :class="{
                'outline outline-2 outline-blue-400 bg-blue-500/20!': isSelected(node.loc),
                'border-l-blue-500!': isStatementLhs(node.loc),
                'border-l-green-500!': isStatementRhs(node.loc),
                'border-l-yellow-400!': isChanged(node.loc) && !isStatementLhs(node.loc) && !isStatementRhs(node.loc),
                'border-l-blue-400!': isHoverTarget(node.loc) && !hasCodeHighlight(node.loc) && !isSelected(node.loc),
                'ring-2 ring-blue-400/40': isHoverBoosted(node.loc),
                'bg-purple-500/10! ring-1 ring-purple-400/60': isArrowSourceCard(node.loc) && !isSelected(node.loc),
                'bg-orange-500/10! ring-1 ring-orange-400/60': isArrowTargetCard(node.loc) && !isSelected(node.loc),
                'opacity-40': node.scope !== 'local',
              }"
              @click="node.loc.address !== null && emit('selectCell', node.loc.address)"
              @pointerenter="hover.setHover(node.loc, 'stack')"
              @pointerleave="hover.setHover(null, null)"
            >
              <!-- Address bar: address left, var name + type right -->
              <div class="flex items-center justify-between border-b border-gray-200 rounded-t-md bg-gray-100 px-2 py-0.5 text-[10px] dark:border-gray-700 dark:bg-gray-800/80">
                <span class="text-gray-500 dark:text-gray-400">{{ formatLoc(node.loc) }}</span>
                <div class="flex items-center gap-1">
                  <span class="text-blue-600/80 dark:text-blue-300/80">{{ node.label }}</span>
                  <span class="text-gray-400 dark:text-gray-500">{{ node.typeLabel }}</span>
                </div>
              </div>

              <!-- Value area -->
              <div class="px-2 py-1 text-xs">
                <!-- Struct: show fields -->
                <template v-if="node.kind === 'struct'">
                  <template v-for="field in structFieldRows(node)" :key="field.key">
                    <!-- Complex value (struct/array): field name then value below -->
                    <div
                      v-if="field.node.kind === 'struct' || field.node.kind === 'array'"
                      :data-field-address="field.node.loc.key"
                      class="py-0.5 transition-colors"
                    >
                      <span class="text-gray-500">{{ field.name }}:</span>
                      <div class="pl-2">
                        <DSValue
                          :node="field.node"
                          :highlighted-field-loc="hover.fieldLoc.value"
                          :statement-lhs-addresses="statementLhsAddresses"
                          :statement-rhs-addresses="statementRhsAddresses"
                          @navigate="handleClickPointer"
                          @hover-node="handleHoverPointerStack"
                        />
                      </div>
                    </div>
                    <!-- Simple value: inline row -->
                    <div
                      v-else
                      :data-field-address="field.node.loc.key"
                      class="flex items-baseline justify-between gap-4 py-0.5 transition-colors"
                      :class="{
                        'bg-blue-500/15 rounded px-1 -mx-1': isFieldHighlighted(field.node.loc),
                        'bg-blue-500/10 rounded px-1 -mx-1': isStatementLhs(field.node.loc),
                        'bg-green-500/10 rounded px-1 -mx-1': isStatementRhs(field.node.loc),
                      }"
                    >
                      <span class="shrink-0 text-gray-500">{{ field.name }}</span>
                      <AddressLink
                        v-if="field.node.kind === 'pointer'"
                        :loc="targetOf(field.node)"
                        :source-loc="field.node.loc"
                        @navigate="handleClickPointer"
                        @hover="handleHoverPointerStack($event); handleHoverPointerLink($event, field.node.loc)"
                      />
                      <span v-else class="text-orange-600 font-semibold dark:text-orange-300">{{ field.node.display }}</span>
                    </div>
                  </template>
                </template>

                <!-- Array: recursive rendering -->
                <template v-else-if="node.kind === 'array'">
                  <DSValue
                    :node="node"
                    :highlighted-field-loc="hover.fieldLoc.value"
                    :statement-lhs-addresses="statementLhsAddresses"
                    :statement-rhs-addresses="statementRhsAddresses"
                    @navigate="handleClickPointer"
                    @hover-node="handleHoverPointerStack"
                  />
                </template>

                <!-- Pointer -->
                <template v-else-if="node.kind === 'pointer'">
                  <AddressLink
                    :loc="targetOf(node)"
                    :source-loc="node.loc"
                    @navigate="handleClickPointer"
                    @hover="handleHoverPointerStack($event); handleHoverPointerLink($event, node.loc)"
                  />
                </template>

                <!-- Primitive -->
                <template v-else>
                  <span class="text-orange-600 font-semibold dark:text-orange-300">{{ node.display }}</span>
                </template>
              </div>
            </div>
          </TransitionGroup>

          <div v-if="stackRoots.length === 0" class="flex flex-1 items-center justify-center text-xs text-gray-500 italic">
            No stack variables
          </div>
        </div>
      </Pane>

      <!-- Heap column -->
      <Pane :size="50" :min-size="15" data-testid="heap-column" class="min-h-0 flex flex-col border border-gray-200 rounded-lg dark:border-gray-800">
        <!-- Sticky header -->
        <div class="sticky top-0 z-10 flex items-center justify-between border-b border-gray-200 rounded-t-lg bg-gray-50 px-2 py-1.5 dark:border-gray-700 dark:bg-gray-900">
          <span class="text-[10px] text-gray-500 font-semibold tracking-wide uppercase dark:text-gray-400">Heap</span>
          <span class="rounded bg-green-100 px-1.5 py-0.5 text-[10px] text-green-700 dark:bg-green-900/60 dark:text-green-300">
            {{ heapAllocCount }} {{ heapAllocCount === 1 ? 'allocation' : 'allocations' }}
          </span>
        </div>
        <!-- Scrollable body -->
        <div data-overlay-clip-region class="scrollbar-hidden relative min-h-0 flex flex-1 flex-col gap-1.5 overflow-y-auto overscroll-none p-1.5">
          <TransitionGroup name="heap-cell">
            <MemoryCell
              v-for="node in heapRoots"
              :key="node.loc.key"
              :data-loc="node.loc.key"
              data-anchor-edge="left"
              :data-testid="`heap-cell-${node.loc.address}`"
              :node="node"
              :changed="isChanged(node.loc)"
              :highlighted-field-loc="hover.fieldLoc.value"
              :statement-lhs-addresses="statementLhsAddresses"
              :statement-rhs-addresses="statementRhsAddresses"
              :class="{
                'outline outline-2 outline-blue-400': isSelected(node.loc),
                'border-l-blue-500!': isStatementLhs(node.loc),
                'border-l-green-500!': isStatementRhs(node.loc),
                'border-l-blue-400!': isHoverTarget(node.loc) && !hasCodeHighlight(node.loc) && !isSelected(node.loc),
                'ring-2 ring-blue-400/40': isHoverBoosted(node.loc),
                'bg-purple-500/10! ring-1 ring-purple-400/60': isArrowSourceCard(node.loc) && !isSelected(node.loc),
                'bg-orange-500/10! ring-1 ring-orange-400/60': isArrowTargetCard(node.loc) && !isSelected(node.loc),
              }"
              @click-pointer="handleClickPointer"
              @hover-pointer="handleHoverPointerHeap"
              @click-cell="emit('selectCell', $event)"
            />
          </TransitionGroup>
          <div v-if="heapRoots.length === 0" class="flex flex-1 items-center justify-center text-xs text-gray-500 italic">
            No heap allocations
          </div>
        </div>
      </Pane>
    </Splitpanes>
  </div>
</template>

<style scoped>
.stack-cell-enter-from {
  opacity: 0;
  transform: translateX(-12px);
}
.stack-cell-enter-active {
  transition: all 0.25s ease-out;
}
.stack-cell-leave-active {
  transition: all 0.3s ease-in;
  position: absolute;
  width: 100%;
}
.stack-cell-leave-to {
  opacity: 0;
  transform: translateX(16px);
}
.stack-cell-move {
  transition: transform 0.3s ease;
}

.heap-cell-enter-from {
  opacity: 0;
  transform: scale(0.95);
}
.heap-cell-enter-active {
  transition: all 0.25s ease-out;
}
.heap-cell-leave-active {
  transition: all 0.35s ease-in;
  position: absolute;
  width: 100%;
}
.heap-cell-leave-to {
  opacity: 0;
  transform: translateX(16px) scale(0.95);
}
.heap-cell-move {
  transition: transform 0.3s ease;
}
</style>
