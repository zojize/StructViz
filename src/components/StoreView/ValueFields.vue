<script setup lang="ts">
import type { ValueNode } from '~/language-support/contract/values'
import { computed } from 'vue'
import { useObjectInspection } from '~/composables/useObjectInspection'
import { useActiveAdapter } from '~/language-support/injection'
import { effectMatches } from '~/visualization/effects'

const props = defineProps<{ node: ValueNode, graph?: boolean, suppressClick?: boolean }>()
const adapter = useActiveAdapter()
const inspection = useObjectInspection()
const fields = computed(() => props.node.children().filter(node => node.kind !== 'padding'))
const mapping = computed(() => props.node.displayHint?.container === 'mapping')
function changed(node: ValueNode) {
  return effectMatches(adapter.value.lastStep.value.writes, node.loc, adapter.value.values)
}
</script>

<template>
  <div class="store-fields text-xs font-mono" :class="{ mapping, graph }">
    <div v-if="mapping" class="store-field-head">
      <span>key</span><span>value</span>
    </div>
    <div v-else-if="graph && node.kind === 'struct'" class="text-accent-cyan font-semibold">
      {{ node.typeLabel }} {
    </div>
    <button
      v-for="field in fields" :key="field.loc.key" type="button" class="store-field" :data-field-addr="field.loc.key" :data-store-source="graph ? undefined : field.loc.key"
      :class="{ 'store-inspected': inspection?.activeLoc.value?.key === field.loc.key, 'store-written': changed(field) }"
      :aria-label="`${node.loc.key}.${field.label}: ${field.display}`"
      @pointerenter="inspection?.inspect(field.loc)" @pointerleave="inspection?.inspect(null)" @focus="inspection?.inspect(field.loc)" @blur="inspection?.inspect(null)" @click.stop="!suppressClick && inspection?.pin(field.loc)"
    >
      <span class="store-field-name">{{ mapping ? JSON.stringify(field.label) : field.label }}{{ graph && !mapping ? ':' : '' }}</span>
      <span :class="field.pointer ? (field.pointer.isNull ? 'text-red-400' : 'text-green-600 dark:text-green-400') : field.kind === 'string' ? 'text-teal-600 dark:text-teal-300' : field.kind === 'undefined' ? 'text-gray-400 italic' : 'text-orange-600 font-semibold dark:text-orange-300'">{{ field.display }}</span>
    </button>
    <div v-if="graph && !mapping && node.kind === 'struct'" class="text-accent-cyan font-semibold">
      }
    </div>
    <div v-if="!fields.length" class="p-1 text-xs text-gray-400 italic">
      {{ node.kind === 'array' ? '[]' : '{}' }}
    </div>
  </div>
</template>

<style scoped>
.store-field-head {
  display: flex;
  justify-content: space-between;
  padding: 3px 0;
  font: 8px sans-serif;
  text-transform: uppercase;
  color: #9ca3af;
}
.store-field {
  width: 100%;
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 16px;
  border: 0;
  border-bottom: 1px solid #9ca3af30;
  background: transparent;
  text-align: left;
  padding: 4px 0;
  cursor: pointer;
  font: inherit;
}
.store-field:last-child {
  border-bottom: 0;
}
.store-field-name {
  color: #6b7280;
  overflow-wrap: anywhere;
}
.dark .store-field-name {
  color: #9ca3af;
}
.mapping .store-field-name {
  color: #0d9488;
}
.dark .mapping .store-field-name {
  color: #5eead4;
}
.graph .store-field {
  border: 0;
  padding: 2px 2px 2px 12px;
}
.graph.mapping .store-field {
  border-top: 1px solid #9ca3af25;
  padding-left: 3px;
}
.store-written {
  background: #eab30820;
}
.store-inspected {
  background: #a78bfa25;
  outline: 1px solid #a78bfa60;
  border-radius: 3px;
}
.store-field:focus-visible {
  outline: 2px solid #60a5fa;
}
</style>
