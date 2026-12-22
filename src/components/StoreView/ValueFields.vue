<script setup lang="ts">
import type { ValueNode } from '~/language-support/contract/values'
import { computed } from 'vue'
import { useObjectInspection } from '~/composables/useObjectInspection'
import { useStatementHighlights } from '~/composables/useStatementHighlights'
import { valueText } from './valueText'

const props = defineProps<{ node: ValueNode, graph?: boolean, suppressClick?: boolean, limit?: number }>()
const { accessAttributes } = useStatementHighlights()
const inspection = useObjectInspection()
const fields = computed(() => {
  const result: ValueNode[] = []
  for (const field of props.node.children()) {
    if (field.kind !== 'padding')
      result.push(field)
    if (result.length === props.limit)
      break
  }
  return result
})
const mapping = computed(() => props.node.displayHint?.container === 'mapping')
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
      :class="{ 'store-inspected': inspection?.activeLoc.value?.key === field.loc.key }"
      :data-shared-reference="inspection?.sharesTarget(field) || undefined"
      v-bind="accessAttributes(field)" :aria-pressed="inspection?.pinned.value?.key === field.loc.key"
      :aria-label="`${node.loc.key}.${field.label}: ${field.display}`"
      @pointerenter="inspection?.inspect(field.loc)" @pointerleave="inspection?.inspect(null)" @focus="inspection?.inspect(field.loc)" @blur="inspection?.inspect(null)" @click.stop="!suppressClick && inspection?.pin(field.loc)"
    >
      <span class="store-field-name">{{ mapping ? JSON.stringify(field.label) : field.label }}{{ graph && !mapping ? ':' : '' }}</span>
      <span :class="valueText(field)">{{ field.display }}</span>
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
  font: 0.625rem sans-serif;
  text-transform: uppercase;
  color: #475569;
}
.dark .store-field-head {
  color: #cbd5e1;
}
.store-field {
  width: 100%;
  min-height: 24px;
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 16px;
  border: 0;
  border-bottom: 1px solid #9ca3af30;
  background: transparent;
  text-align: left;
  padding: 4px 6px;
  overflow-wrap: anywhere;
  cursor: pointer;
  font: inherit;
}
.store-field:last-child {
  border-bottom: 0;
}
.store-field-name {
  color: #475569;
  overflow-wrap: anywhere;
}
.dark .store-field-name {
  color: #cbd5e1;
}
.mapping .store-field-name {
  color: #115e59;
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
@media (pointer: coarse) {
  .store-field {
    min-height: 44px;
  }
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
