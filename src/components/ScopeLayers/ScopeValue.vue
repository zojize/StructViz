<script setup lang="ts">
import type { ScopeSize } from './model'
import type { ValueNode } from '~/language-support/contract/values'
import { useResizeObserver } from '@vueuse/core'
import { computed, useId, useTemplateRef } from 'vue'
import ObjectCard from '~/components/StoreView/ObjectCard.vue'
import { useObjectInspection } from '~/composables/useObjectInspection'
import { useActiveAdapter } from '~/language-support/injection'
import { effectMatches } from '~/visualization/effects'

const props = defineProps<{ node: ValueNode, kind: 'binding' | 'object', dragKey: string, suppressClick: boolean }>()
const emit = defineEmits<{ measure: [size: ScopeSize], move: [dx: number, dy: number], arrange: [] }>()
const element = useTemplateRef<HTMLElement>('element')
const moveHelpId = useId()
const adapter = useActiveAdapter()
const inspection = useObjectInspection()!
const changed = computed(() => effectMatches(adapter.value.lastStep.value.writes, props.node.loc, adapter.value.values))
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
      <ObjectCard :node="node" :suppress-click="suppressClick" />
    </div>
    <button
      v-else type="button" class="binding-value"
      :class="{ inspected: inspection.activeLoc.value?.key === node.loc.key, written: changed }"
      :title="`${node.label}: ${node.display}`" :aria-label="`${node.label} = ${node.display}`"
      @pointerenter="inspection.inspect(node.loc)" @pointerleave="inspection.inspect(null)"
      @focus="inspection.inspect(node.loc)" @blur="inspection.inspect(null)"
      @click="!suppressClick && inspection.pin(node.loc)"
    >
      <span class="text-[11px] text-gray-500 dark:text-gray-400">{{ node.label }}</span>
      <span :class="node.pointer ? (node.pointer.isNull ? 'text-red-400' : 'text-green-600 dark:text-green-400') : node.kind === 'string' ? 'text-teal-600 dark:text-teal-300' : 'text-orange-600 dark:text-orange-300'">{{ node.display }}</span>
      <span v-if="inspection.pinned.value?.key === node.loc.key" class="absolute right-1 top-1 text-[8px] text-purple-400">●</span>
    </button>
  </div>
</template>

<style scoped>
.scope-value {
  box-sizing: border-box;
}
.binding-container {
  width: 160px;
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
.drag-handle:hover,
.drag-handle:focus-visible {
  background: #9ca3af20;
}
.drag-handle:active {
  cursor: grabbing;
}
.drag-handle:focus-visible {
  outline: 2px solid #a78bfa;
  outline-offset: 1px;
}
@media (pointer: coarse) {
  .drag-handle {
    min-height: 44px;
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
  width: 160px;
  min-height: 48px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 5px 10px;
  border: 1px solid #9ca3af60;
  border-radius: 8px;
  background: #fff;
  font: 12px monospace;
  cursor: pointer;
  overflow-wrap: anywhere;
}
.binding-value.inspected {
  background: #faf5ff;
  border-color: #a78bfa;
}
.binding-value.written {
  box-shadow: inset 0 0 0 1px #eab30865;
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
