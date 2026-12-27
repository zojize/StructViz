<script setup lang="ts">
import type { Loc, ValueNode } from '~/language-support/contract/values'
import { computed } from 'vue'
import AddressLink from '~/components/AddressLink.vue'
import ValueFields from '~/components/StoreView/ValueFields.vue'
import { valueText } from '~/components/StoreView/valueText'
import { useObjectInspection } from '~/composables/useObjectInspection'
import { useStatementHighlights } from '~/composables/useStatementHighlights'
import { sameLoc } from '~/language-support/contract/values'

const props = defineProps<{
  /** The value node to render (scalar, pointer, struct, or array). */
  suppressClick?: boolean
  node: ValueNode
  /** Accumulated array-subscript prefix for nested arrays, e.g. "[1]". */
  indexPrefix?: string
  /** Field loc to highlight (from referenced-by hover or arrow hover). */
  highlightedFieldLoc?: Loc | null
  /** Grid-inlining map (pointer-leaf `loc.key` → target root) from
   *  `computeGridInlining`. A grid cell whose key is present renders its target
   *  root inline instead of a link; threaded unchanged through every recursive
   *  DSValue so a grid nested inside a struct/array still resolves its cells. */
  inlineTargets?: ReadonlyMap<string, ValueNode>
}>()

const emit = defineEmits<{
  navigate: [loc: Loc]
  hoverNode: [loc: Loc | null]
}>()

const inspection = useObjectInspection()
const statementHighlights = useStatementHighlights()

// Data all comes pre-decoded off the value node — no memory reads here.
// Cross-view identity is Loc-keyed (design §4 migration complete): field
// anchors stamp `loc.key`, highlight compares use `sameLoc`.
const isPrimitive = computed(() =>
  props.node.kind === 'int' || props.node.kind === 'float'
  || props.node.kind === 'char' || props.node.kind === 'bool'
  || props.node.kind === 'string' || props.node.kind === 'undefined',
)
const isPointer = computed(() => props.node.kind === 'pointer')
const isArray = computed(() => props.node.kind === 'array')
const isStruct = computed(() => props.node.kind === 'struct')

/** Pointer target loc (byte-NULL when the pointer view is unreadable). */
const pointerTarget = computed(() => props.node.pointer?.target ?? { key: 'unreadable', address: null })

/** Array element nodes (ascending). */
const arrayElements = computed(() => isArray.value ? props.node.children() : [])
/** Struct field nodes in declaration order, padding excluded (the DS card
 *  body never rendered padding rows — the byte view / FieldTable own that). */
const structFields = computed(() =>
  isStruct.value ? props.node.children().filter(c => c.kind !== 'padding') : [],
)

// ---- Grid layout (Task 8) — an array root the producer marked `layout.grid`
//      renders as a 2D CSS grid rather than the flex column. ----

/** This node is a grid-laid-out array. */
const isGrid = computed(() => isArray.value && props.node.layout?.kind === 'grid')
/** Flat grid: explicit column count, elements flow row-major. `undefined` ⇒
 *  nested-row mode (each element is a row). */
const gridCols = computed(() => props.node.layout?.cols)

// A JavaScript array only exposes stored slots. CSS auto-placement would
// slide every later cell into a hole and move it again when the gap fills.
function gridPosition(cell: ValueNode) {
  const cols = gridCols.value
  const index = cell.path[0]
  if (!cols || props.node.loc.address !== null || typeof index !== 'number')
    return
  return { gridColumnStart: index % cols + 1, gridRowStart: Math.floor(index / cols) + 1 }
}

interface GridRow {
  key: string
  /** Cells of a real (griddable) row; empty when this is a fallback row. */
  cells: readonly ValueNode[]
  /** Set for an element that can't be a row (scalar / null / non-inlined
   *  pointer) — rendered full-width, label + value, exactly as the flex list. */
  fallback: ValueNode | null
}

/** Nested-mode model: every grid element becomes a row of cells (a cpp
 *  containment array, or an inlined inner-array/object resolved via
 *  `inlineTargets`) or a full-width fallback. `cols` = widest row; short rows
 *  are padded to it in the template. */
const nestedGrid = computed(() => {
  const rows: GridRow[] = []
  let cols = 1
  for (const elem of arrayElements.value) {
    if (elem.kind === 'array') {
      const cells = elem.children()
      rows.push({ key: elem.loc.key, cells, fallback: null })
      cols = Math.max(cols, cells.length)
    }
    else if (elem.kind === 'pointer' && props.inlineTargets?.has(elem.loc.key)) {
      const cells = props.inlineTargets.get(elem.loc.key)!.children()
      rows.push({ key: elem.loc.key, cells, fallback: null })
      cols = Math.max(cols, cells.length)
    }
    else {
      rows.push({ key: elem.loc.key, cells: [], fallback: elem })
    }
  }
  return { rows, cols }
})

/** Effective node to render in a cell: an inlined pointer leaf becomes its
 *  target root (so struct cells render inline); everything else renders itself. */
function resolveCell(cell: ValueNode): ValueNode {
  return props.inlineTargets?.get(cell.loc.key) ?? cell
}

function isHighlighted(n: ValueNode): boolean {
  return props.highlightedFieldLoc != null && sameLoc(props.highlightedFieldLoc, n.loc)
}

function isLhs(n: ValueNode): boolean {
  return statementHighlights.isWrite(n.loc)
}

function isRhs(n: ValueNode): boolean {
  return statementHighlights.isRead(n.loc)
}
</script>

<template>
  <!-- Primitive value -->
  <span v-if="isPrimitive || node.pointer?.isNull" class="font-semibold" :class="valueText(node)">
    {{ node.display }}
  </span>

  <!-- Pointer value -->
  <AddressLink
    v-else-if="isPointer"
    :loc="pointerTarget"
    :is-null="node.pointer?.isNull"
    @navigate="!suppressClick && (inspection?.enabled.value ? inspection.pin(node.loc) : emit('navigate', $event))"
    @hover="inspection?.enabled.value ? inspection.inspect($event ? node.loc : null) : emit('hoverNode', $event)"
  />

  <!-- Flat grid: `layout.cols` elements per row, flowing row-major. Each
       element is a bordered cell; a pointer cell in `inlineTargets` renders
       its target root inline (grids-of-structs work via DSValue recursion). -->
  <div
    v-else-if="isGrid && gridCols != null"
    :style="{ display: 'grid', gridTemplateColumns: `repeat(${gridCols}, minmax(2.5rem, auto))`, gridAutoRows: 'minmax(1.375rem, auto)', gap: '2px' }"
  >
    <div
      v-for="cell in arrayElements"
      :key="cell.loc.key"
      :style="gridPosition(cell)"
      class="flex items-baseline justify-center border border-gray-300/60 rounded-sm px-1 py-0.5 dark:border-gray-600/60"
      :class="[
        isHighlighted(cell) ? 'bg-blue-500/15' : '',
        isLhs(cell) ? 'bg-blue-500/10' : '',
        isRhs(cell) && !isLhs(cell) ? 'bg-green-500/10' : '',
      ]"
      :data-field-addr="cell.loc.key"
      @click.stop="emit('navigate', cell.loc)"
      @pointerenter="inspection?.enabled.value ? inspection.inspect(cell.loc) : emit('hoverNode', cell.loc)"
      @pointerleave="inspection?.enabled.value ? inspection.inspect(null) : emit('hoverNode', null)"
    >
      <DSValue
        :node="resolveCell(cell)"
        :inline-targets="inlineTargets"
        :suppress-click="suppressClick"
        :highlighted-field-loc="highlightedFieldLoc"

        @navigate="emit('navigate', $event)"
        @hover-node="emit('hoverNode', $event)"
      />
    </div>
  </div>

  <!-- Nested grid: each element is a ROW (a cpp containment array, or an
       inlined inner-array/object). Ineligible elements degrade per-element to
       a full-width label+value fallback row. Short rows pad to the max arity. -->
  <div
    v-else-if="isGrid"
    :style="{ display: 'grid', gridTemplateColumns: `repeat(${nestedGrid.cols}, minmax(2.5rem, auto))`, gap: '2px' }"
  >
    <template v-for="row in nestedGrid.rows" :key="row.key">
      <!-- Fallback element: full-width row, exactly as the flex list. -->
      <div
        v-if="row.fallback"
        class="flex items-baseline justify-between gap-2 rounded px-1 py-0.5"
        :style="{ gridColumn: '1 / -1' }"
        :class="[
          isHighlighted(row.fallback) ? 'bg-blue-500/15' : '',
          isLhs(row.fallback) ? 'bg-blue-500/10' : '',
          isRhs(row.fallback) && !isLhs(row.fallback) ? 'bg-green-500/10' : '',
        ]"
        :data-field-addr="row.fallback.loc.key"
      >
        <span class="text-gray-500 font-mono">{{ (indexPrefix ?? '') + row.fallback.label }}</span>
        <DSValue
          :node="row.fallback"
          :inline-targets="inlineTargets"
          :suppress-click="suppressClick"
          :highlighted-field-loc="highlightedFieldLoc"
          @navigate="emit('navigate', $event)"
          @hover-node="emit('hoverNode', $event)"
        />
      </div>
      <!-- Real row: one bordered cell per element, padded to the grid width. -->
      <template v-else>
        <div
          v-for="cell in row.cells"
          :key="cell.loc.key"
          class="flex items-baseline justify-center border border-gray-300/60 rounded-sm px-1 py-0.5 dark:border-gray-600/60"
          :class="[
            isHighlighted(cell) ? 'bg-blue-500/15' : '',
            isLhs(cell) ? 'bg-blue-500/10' : '',
            isRhs(cell) && !isLhs(cell) ? 'bg-green-500/10' : '',
          ]"
          :data-field-addr="cell.loc.key"
          @click.stop="emit('navigate', cell.loc)"
          @pointerenter="inspection?.enabled.value ? inspection.inspect(cell.loc) : emit('hoverNode', cell.loc)"
          @pointerleave="inspection?.enabled.value ? inspection.inspect(null) : emit('hoverNode', null)"
        >
          <DSValue
            :node="resolveCell(cell)"
            :inline-targets="inlineTargets"
            :suppress-click="suppressClick"
            :highlighted-field-loc="highlightedFieldLoc"

            @navigate="emit('navigate', $event)"
            @hover-node="emit('hoverNode', $event)"
          />
        </div>
        <div v-for="p in (nestedGrid.cols - row.cells.length)" :key="`pad-${row.key}-${p}`" aria-hidden="true" />
      </template>
    </template>
  </div>

  <!-- Array: render each element recursively -->
  <div v-else-if="isArray" class="flex flex-col">
    <template v-for="elem in arrayElements" :key="elem.loc.key">
      <!-- If element is itself an array, recurse without extra wrapper -->
      <template v-if="elem.kind === 'array'">
        <DSValue
          :node="elem"
          :index-prefix="(indexPrefix ?? '') + elem.label"
          :inline-targets="inlineTargets"
          :suppress-click="suppressClick"
          @navigate="emit('navigate', $event)"
          @hover-node="emit('hoverNode', $event)"
        />
      </template>
      <!-- Leaf element -->
      <div
        v-else
        class="flex items-baseline justify-between gap-2 rounded px-1 py-0.5"
        :data-field-addr="elem.loc.key"
        :class="[
          isHighlighted(elem) ? 'bg-blue-500/15' : '',
          isLhs(elem) ? 'bg-blue-500/10' : '',
          isRhs(elem) && !isLhs(elem) ? 'bg-green-500/10' : '',
        ]"
        @pointerenter="inspection?.enabled.value && inspection.inspect(elem.loc)"
        @pointerleave="inspection?.enabled.value && inspection.inspect(null)"
      >
        <span class="text-gray-500 font-mono">{{ (indexPrefix ?? '') + elem.label }}</span>
        <DSValue
          :node="elem"
          :inline-targets="inlineTargets"
          :suppress-click="suppressClick"
          @navigate="emit('navigate', $event)"
          @hover-node="emit('hoverNode', $event)"
        />
      </div>
    </template>
  </div>

  <ValueFields v-else-if="node.displayHint?.container" :node="node" :suppress-click="suppressClick" graph />

  <!-- Struct: render fields -->
  <div v-else-if="isStruct && structFields.length > 0" class="flex flex-col">
    <div class="text-accent-cyan font-semibold">
      {{ node.typeLabel }} {
    </div>
    <template v-for="field in structFields" :key="field.loc.key">
      <!-- Complex value (struct/array): field name then value below, indented -->
      <template v-if="field.kind === 'struct' || field.kind === 'array'">
        <div
          class="py-0.5 pl-3"
          :class="[
            isHighlighted(field) ? 'bg-blue-500/15 rounded' : '',
            isLhs(field) ? 'bg-blue-500/10 rounded' : '',
            isRhs(field) && !isLhs(field) ? 'bg-green-500/10 rounded' : '',
          ]"
          :data-field-addr="field.loc.key"
        >
          <span class="text-gray-500 font-mono">{{ field.label }}:</span>
          <div class="pl-2">
            <DSValue
              :node="field"
              :inline-targets="inlineTargets"
              :suppress-click="suppressClick"
              :highlighted-field-loc="highlightedFieldLoc"
              @navigate="emit('navigate', $event)"
              @hover-node="emit('hoverNode', $event)"
            />
          </div>
        </div>
      </template>
      <!-- Simple value: inline row -->
      <div
        v-else
        class="flex items-baseline justify-between gap-4 rounded px-1 py-0.5 pl-3"
        :class="[
          isHighlighted(field) ? 'bg-blue-500/15' : '',
          isLhs(field) ? 'bg-blue-500/10' : '',
          isRhs(field) && !isLhs(field) ? 'bg-green-500/10' : '',
        ]"
        :data-field-addr="field.loc.key"
      >
        <span class="shrink-0 text-gray-500 font-mono">{{ field.label }}:</span>
        <DSValue
          :node="field"
          :inline-targets="inlineTargets"
          :suppress-click="suppressClick"
          :highlighted-field-loc="highlightedFieldLoc"

          @navigate="emit('navigate', $event)"
          @hover-node="emit('hoverNode', $event)"
        />
      </div>
    </template>
    <div class="text-accent-cyan font-semibold">
      }
    </div>
  </div>

  <!-- Fallback -->
  <span v-else class="text-gray-500">
    {{ node.typeLabel }}
  </span>
</template>
