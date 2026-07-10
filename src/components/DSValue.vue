<script setup lang="ts">
import type { Loc, ValueNode } from '~/composables/adapters/values'
import { computed } from 'vue'
import AddressLink from '~/components/AddressLink.vue'
import { byteLoc, sameLoc } from '~/composables/adapters/values'
import { NULL_ADDRESS } from '~/composables/interpreter/types'

const props = defineProps<{
  /** The value node to render (scalar, pointer, struct, or array). */
  node: ValueNode
  /** Accumulated array-subscript prefix for nested arrays, e.g. "[1]". */
  indexPrefix?: string
  /** Field loc to highlight (from referenced-by hover or arrow hover). */
  highlightedFieldLoc?: Loc | null
  /** Statement LHS/RHS addresses for per-field code highlighting (byte-view
   *  numeric statement concept; addressless locs never match). */
  statementLhsAddresses?: ReadonlySet<number>
  statementRhsAddresses?: ReadonlySet<number>
}>()

const emit = defineEmits<{
  navigate: [loc: Loc]
  hoverNode: [loc: Loc | null]
}>()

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

/** Value-text color by scalar kind (object-language producers add string /
 *  undefined; cpp scalars stay orange). String reads as a literal (teal),
 *  undefined as absence (muted italic); everything else keeps the number
 *  color. Kept in sync with FieldTable's inline scalar rows. */
const primitiveClass = computed(() => {
  if (props.node.kind === 'undefined')
    return 'text-gray-400 italic dark:text-gray-500'
  if (props.node.kind === 'string')
    return 'text-teal-600 font-semibold dark:text-teal-300'
  return 'text-orange-600 font-semibold dark:text-orange-300'
})

/** Pointer target loc (byte-NULL when the pointer view is unreadable). */
const pointerTarget = computed(() => props.node.pointer?.target ?? byteLoc(NULL_ADDRESS))

/** Array element nodes (ascending). */
const arrayElements = computed(() => isArray.value ? props.node.children() : [])
/** Struct field nodes in declaration order, padding excluded (the DS card
 *  body never rendered padding rows — the byte view / FieldTable own that). */
const structFields = computed(() =>
  isStruct.value ? props.node.children().filter(c => c.kind !== 'padding') : [],
)

function isHighlighted(n: ValueNode): boolean {
  return props.highlightedFieldLoc != null && sameLoc(props.highlightedFieldLoc, n.loc)
}

function isLhs(n: ValueNode): boolean {
  return n.loc.address !== null && (props.statementLhsAddresses?.has(n.loc.address) ?? false)
}

function isRhs(n: ValueNode): boolean {
  return n.loc.address !== null && (props.statementRhsAddresses?.has(n.loc.address) ?? false)
}
</script>

<template>
  <!-- Primitive value -->
  <span v-if="isPrimitive" :class="primitiveClass">
    {{ node.display }}
  </span>

  <!-- Pointer value -->
  <AddressLink
    v-else-if="isPointer"
    :loc="pointerTarget"
    :is-null="node.pointer?.isNull"
    @navigate="emit('navigate', $event)"
    @hover="emit('hoverNode', $event)"
  />

  <!-- Array: render each element recursively -->
  <div v-else-if="isArray" class="flex flex-col">
    <template v-for="elem in arrayElements" :key="elem.loc.key">
      <!-- If element is itself an array, recurse without extra wrapper -->
      <template v-if="elem.kind === 'array'">
        <DSValue
          :node="elem"
          :index-prefix="(indexPrefix ?? '') + elem.label"
          @navigate="emit('navigate', $event)"
          @hover-node="emit('hoverNode', $event)"
        />
      </template>
      <!-- Leaf element -->
      <div
        v-else
        class="flex items-baseline justify-between gap-2 rounded px-1 py-0.5"
        :class="[
          isHighlighted(elem) ? 'bg-blue-500/15' : '',
          isLhs(elem) ? 'bg-blue-500/10' : '',
          isRhs(elem) && !isLhs(elem) ? 'bg-green-500/10' : '',
        ]"
      >
        <span class="text-gray-500 font-mono">{{ (indexPrefix ?? '') + elem.label }}</span>
        <DSValue
          :node="elem"
          @navigate="emit('navigate', $event)"
          @hover-node="emit('hoverNode', $event)"
        />
      </div>
    </template>
  </div>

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
          :highlighted-field-loc="highlightedFieldLoc"
          :statement-lhs-addresses="statementLhsAddresses"
          :statement-rhs-addresses="statementRhsAddresses"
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
