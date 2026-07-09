<script setup lang="ts">
import type { ValueNode } from '~/composables/adapters/values'
import { computed } from 'vue'
import AddressLink from '~/components/AddressLink.vue'
import DSValue from '~/components/DSValue.vue'
import { formatAddr } from '~/composables/interpreter/helpers'

const props = defineProps<{
  /** Root value node for this heap allocation (struct, array, or scalar). */
  node: ValueNode
  changed?: boolean
  highlightedFieldAddress?: number | null
  statementLhsAddresses?: ReadonlySet<number>
  statementRhsAddresses?: ReadonlySet<number>
}>()

const emit = defineEmits<{
  clickPointer: [address: number]
  /** Emitted when the user hovers a pointer field/value inside this cell.
   *  `target` is the pointed-to address (null on leave); `source` is the
   *  byte address of the pointer itself, for arrow rendering. */
  hoverPointer: [target: number | null, source: number]
  clickCell: [address: number]
}>()

const structName = computed(() => props.node.kind === 'struct' ? props.node.typeLabel : null)

interface FieldRow { key: string, name: string, node: ValueNode }

/** Struct fields as flat rows, array fields exploded to one row per element
 *  (n-d arrays recurse with subscript prefixes); padding excluded. */
const fieldRows = computed((): FieldRow[] => {
  if (props.node.kind !== 'struct')
    return []
  const rows: FieldRow[] = []
  function flatten(prefix: string, arrayNode: ValueNode) {
    for (const el of arrayNode.children()) {
      if (el.kind === 'array')
        flatten(prefix + el.label, el)
      else
        rows.push({ key: el.loc.key, name: prefix + el.label, node: el })
    }
  }
  for (const child of props.node.children()) {
    if (child.kind === 'padding')
      continue
    if (child.kind === 'array') {
      flatten(child.label, child)
      continue
    }
    rows.push({ key: child.loc.key, name: child.label, node: child })
  }
  return rows
})

const isAggregate = computed(() => props.node.kind === 'struct' || props.node.kind === 'array')
</script>

<template>
  <div
    class="cursor-pointer border border-l-3 border-gray-200 rounded-md bg-white p-2 text-xs shadow-sm transition-all dark:border-gray-700 dark:bg-gray-900"
    :class="{
      'border-l-yellow-400!': changed,
    }"
    @click="emit('clickCell', node.loc.address!)"
  >
    <!-- Header: struct name prominent, address + type subtle -->
    <div class="mb-1.5 flex items-baseline justify-between gap-2">
      <div class="flex items-baseline gap-1.5">
        <span v-if="structName" class="text-sm text-accent-cyan font-bold">{{ structName }}</span>
        <span v-else class="text-sm text-gray-600 dark:text-gray-400">{{ node.typeLabel }}</span>
      </div>
      <span class="text-[10px] text-gray-500 font-mono">{{ formatAddr(node.loc.address!) }}</span>
    </div>

    <!-- Struct with fields -->
    <template v-if="structName && fieldRows.length">
      <div
        v-for="field in fieldRows"
        :key="field.key"
        :data-field-address="field.node.loc.address"
        class="flex items-baseline justify-between gap-4 border-b border-gray-200 py-1 font-mono transition-colors last:border-b-0 dark:border-gray-200/10"
        :class="{
          'bg-blue-500/15! rounded px-1 -mx-1': highlightedFieldAddress === field.node.loc.address,
          'bg-blue-500/10! rounded px-1 -mx-1': highlightedFieldAddress !== field.node.loc.address && statementLhsAddresses?.has(field.node.loc.address!),
          'bg-green-500/10! rounded px-1 -mx-1': highlightedFieldAddress !== field.node.loc.address && !statementLhsAddresses?.has(field.node.loc.address!) && statementRhsAddresses?.has(field.node.loc.address!),
        }"
      >
        <span class="shrink-0 text-gray-500">{{ field.name }}</span>
        <AddressLink
          v-if="field.node.kind === 'pointer'"
          :address="field.node.pointer?.target.address ?? 0"
          :source-address="field.node.loc.address!"
          @navigate="emit('clickPointer', $event)"
          @hover="emit('hoverPointer', $event, field.node.loc.address!)"
        />
        <span v-else class="text-orange-600 font-semibold font-mono dark:text-orange-300">{{ field.node.display }}</span>
      </div>
    </template>

    <!-- Array aggregate: recursive rendering -->
    <template v-else-if="isAggregate">
      <DSValue
        :node="node"
        :highlighted-field-address="highlightedFieldAddress"
        :statement-lhs-addresses="statementLhsAddresses"
        :statement-rhs-addresses="statementRhsAddresses"
        @navigate="emit('clickPointer', $event)"
      />
    </template>

    <!-- Primitive / pointer value -->
    <template v-else>
      <div class="font-mono">
        <AddressLink
          v-if="node.kind === 'pointer'"
          :address="node.pointer?.target.address ?? 0"
          :source-address="node.loc.address!"
          @navigate="emit('clickPointer', $event)"
          @hover="emit('hoverPointer', $event, node.loc.address!)"
        />
        <span v-else class="text-orange-300 font-semibold">{{ node.display }}</span>
      </div>
    </template>
  </div>
</template>
