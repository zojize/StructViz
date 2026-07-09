<script setup lang="ts">
import type { ValueNode } from '~/composables/adapters/values'
import { computed } from 'vue'
import AddressLink from '~/components/AddressLink.vue'

const props = defineProps<{
  /** The value node to render (scalar, pointer, struct, or array). */
  node: ValueNode
  /** Accumulated array-subscript prefix for nested arrays, e.g. "[1]". */
  indexPrefix?: string
  /** Field address to highlight (from referenced-by hover or arrow hover). */
  highlightedFieldAddress?: number | null
  /** Statement LHS/RHS addresses for per-field code highlighting. */
  statementLhsAddresses?: ReadonlySet<number>
  statementRhsAddresses?: ReadonlySet<number>
}>()

const emit = defineEmits<{
  navigate: [address: number]
  hoverNode: [address: number | null]
}>()

// Data all comes pre-decoded off the value node — no memory reads here. The
// glue stays numeric (loc.address) while the highlight/arrow layer is
// number-keyed (design §4 staging).
const isPrimitive = computed(() =>
  props.node.kind === 'int' || props.node.kind === 'float'
  || props.node.kind === 'char' || props.node.kind === 'bool'
  || props.node.kind === 'string' || props.node.kind === 'undefined',
)
const isPointer = computed(() => props.node.kind === 'pointer')
const isArray = computed(() => props.node.kind === 'array')
const isStruct = computed(() => props.node.kind === 'struct')

/** Pointer target address (0 for NULL / unresolved). */
const pointerAddress = computed(() => props.node.pointer?.target.address ?? 0)

/** Array element nodes (ascending). */
const arrayElements = computed(() => isArray.value ? props.node.children() : [])
/** Struct field nodes in declaration order, padding excluded (the DS card
 *  body never rendered padding rows — the byte view / FieldTable own that). */
const structFields = computed(() =>
  isStruct.value ? props.node.children().filter(c => c.kind !== 'padding') : [],
)
</script>

<template>
  <!-- Primitive value -->
  <span v-if="isPrimitive" class="text-orange-600 font-semibold dark:text-orange-300">
    {{ node.display }}
  </span>

  <!-- Pointer value -->
  <AddressLink
    v-else-if="isPointer"
    :address="pointerAddress"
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
          highlightedFieldAddress === elem.loc.address ? 'bg-blue-500/15' : '',
          statementLhsAddresses?.has(elem.loc.address!) ? 'bg-blue-500/10' : '',
          statementRhsAddresses?.has(elem.loc.address!) && !statementLhsAddresses?.has(elem.loc.address!) ? 'bg-green-500/10' : '',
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
            highlightedFieldAddress === field.loc.address ? 'bg-blue-500/15 rounded' : '',
            statementLhsAddresses?.has(field.loc.address!) ? 'bg-blue-500/10 rounded' : '',
            statementRhsAddresses?.has(field.loc.address!) && !statementLhsAddresses?.has(field.loc.address!) ? 'bg-green-500/10 rounded' : '',
          ]"
          :data-field-addr="field.loc.address"
        >
          <span class="text-gray-500 font-mono">{{ field.label }}:</span>
          <div class="pl-2">
            <DSValue
              :node="field"
              :highlighted-field-address="highlightedFieldAddress"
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
          highlightedFieldAddress === field.loc.address ? 'bg-blue-500/15' : '',
          statementLhsAddresses?.has(field.loc.address!) ? 'bg-blue-500/10' : '',
          statementRhsAddresses?.has(field.loc.address!) && !statementLhsAddresses?.has(field.loc.address!) ? 'bg-green-500/10' : '',
        ]"
        :data-field-addr="field.loc.address"
      >
        <span class="shrink-0 text-gray-500 font-mono">{{ field.label }}:</span>
        <DSValue
          :node="field"
          :highlighted-field-address="highlightedFieldAddress"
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
