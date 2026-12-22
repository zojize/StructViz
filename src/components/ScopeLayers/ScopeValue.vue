<script setup lang="ts">
import type { ScopeSize } from './model'
import type { ValueNode } from '~/language-support/contract/values'
import { useResizeObserver } from '@vueuse/core'
import { computed, useId, useTemplateRef } from 'vue'
import ObjectCard from '~/components/StoreView/ObjectCard.vue'
import { valueText } from '~/components/StoreView/valueText'
import { useObjectInspection } from '~/composables/useObjectInspection'
import { useStatementHighlights } from '~/composables/useStatementHighlights'

const props = defineProps<{ node: ValueNode, kind: 'binding' | 'object', dragKey: string, suppressClick: boolean, miniature: boolean }>()
const emit = defineEmits<{ measure: [size: ScopeSize], move: [dx: number, dy: number], arrange: [] }>()
const element = useTemplateRef<HTMLElement>('element')
const moveHelpId = useId()
const inspection = useObjectInspection()!
const { accessAttributes } = useStatementHighlights()
const moveLabel = computed(() => props.kind === 'object' ? `${props.node.typeLabel} ${props.node.loc.key}` : props.node.label)
const moveDirections: Record<string, readonly [number, number]> = { ArrowLeft: [-15, 0], ArrowRight: [15, 0], ArrowUp: [0, -15], ArrowDown: [0, 15] }
function onMoveKey(event: KeyboardEvent) {
  const direction = moveDirections[event.key]
  if (!direction)
    return
  event.preventDefault()
  emit('move', direction[0], direction[1])
}
function onWheel(event: WheelEvent) {
  if (event.ctrlKey || event.metaKey)
    return
  const scroll = event.currentTarget as HTMLElement
  if ((event.deltaY && scroll.scrollHeight > scroll.clientHeight) || (event.deltaX && scroll.scrollWidth > scroll.clientWidth))
    event.stopPropagation()
}
useResizeObserver(element, () => {
  if (element.value)
    emit('measure', { width: element.value.offsetWidth, height: element.value.offsetHeight })
})
</script>

<template>
  <div ref="element" class="scope-value" :class="kind === 'object' ? 'object-value' : 'binding-container'">
    <button type="button" class="drag-handle" :data-drag-key="dragKey" :aria-label="`Move ${moveLabel}`" :aria-describedby="moveHelpId" title="Drag to arrange; use arrow keys when focused, or click for move buttons" @keydown="onMoveKey" @click="!suppressClick && emit('arrange')">
      <span aria-hidden="true">⠿</span><span :id="moveHelpId" class="sr-only">Use arrow keys to move, or activate for move buttons.</span>
    </button>
    <div v-if="kind === 'object'" class="object-scroll" data-scope-scroll @wheel="onWheel">
      <!-- At most 12 rows fit inside the 300px card. A miniature cannot scroll. -->
      <ObjectCard :node="node" :suppress-click="suppressClick" :field-limit="miniature ? 12 : undefined" />
    </div>
    <button
      v-else type="button" class="binding-value"
      :class="{ inspected: inspection.activeLoc.value?.key === node.loc.key }"
      :data-shared-reference="inspection.sharesTarget(node) || undefined"
      v-bind="accessAttributes(node)" :aria-pressed="inspection.pinned.value?.key === node.loc.key"
      @pointerenter="inspection.inspect(node.loc)" @pointerleave="inspection.inspect(null)"
      @focus="inspection.inspect(node.loc)" @blur="inspection.inspect(null)"
      @click="!suppressClick && inspection.pin(node.loc)"
    >
      <span class="binding-name">{{ node.label }}</span>
      <span :class="valueText(node)">{{ node.display }}</span>
      <span v-if="inspection.pinned.value?.key === node.loc.key" aria-hidden="true" class="absolute right-1 top-1 text-[8px] text-purple-700 dark:text-purple-300">●</span>
    </button>
  </div>
</template>

<style scoped>
.scope-value {
  box-sizing: border-box;
}
.binding-container {
  width: var(--binding-width, 160px);
}
.object-value {
  width: 220px;
}
.object-scroll {
  max-height: 300px;
  overflow: auto;
  overscroll-behavior: contain;
  border-radius: 6px;
  padding: 2px;
}
.drag-handle {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  min-height: 24px;
  color: #6b7280;
  cursor: grab;
  touch-action: none;
  -webkit-user-select: none;
  user-select: none;
  border-radius: 6px 6px 0 0;
}
.compact .scope-value {
  display: flex;
  align-items: stretch;
}
.compact .object-value {
  width: 248px;
}
.compact .drag-handle {
  width: 28px;
  flex-shrink: 0;
  border-radius: 6px 0 0 6px;
}
.compact .object-scroll,
.compact .binding-value {
  flex: 1;
  min-width: 0;
}
.compact .binding-value {
  padding-inline: 2px;
}
.drag-handle:hover,
.drag-handle:focus-visible {
  background: #9ca3af20;
}
.drag-handle:active {
  cursor: grabbing;
}
.dark .drag-handle {
  color: #cbd5e1;
}
.drag-handle:focus-visible {
  outline: 2px solid #a78bfa;
  outline-offset: 1px;
}
@media (pointer: coarse) {
  .drag-handle {
    min-height: 44px;
    min-width: 44px;
  }
}
.object-value :deep(.store-field) {
  min-width: 0;
}
.object-value :deep(.store-field > span) {
  min-width: 0;
  overflow-wrap: anywhere;
}
.binding-value {
  position: relative;
  width: 100%;
  min-height: 48px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 5px 10px;
  border: 1px solid #9ca3af60;
  border-radius: 8px;
  background: #fff;
  font: 0.8125rem/1.35 monospace;
  cursor: pointer;
  overflow-wrap: anywhere;
}
.binding-value.inspected {
  background: #faf5ff;
  border-color: #a78bfa;
}
.binding-name {
  font-size: 0.8125rem;
  color: #475569;
}
.dark .binding-name {
  color: #cbd5e1;
}
.binding-value:focus-visible {
  outline: 2px solid #a78bfa;
}
.dark .binding-value {
  background: #20232a;
}
.dark .binding-value.inspected {
  background: #30283e;
}
</style>
