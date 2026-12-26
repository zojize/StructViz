<script setup lang="ts">
import type { ScopeFrame } from './model'
import { computed, useTemplateRef, watch } from 'vue'

const props = defineProps<{
  frames: readonly ScopeFrame[]
  overview: boolean
  focusedKey?: string
  status: string
}>()
defineEmits<{
  follow: []
  overview: []
  focusCall: [key: string]
  zoomIn: []
  zoomOut: []
  reset: []
}>()

const path = useTemplateRef<HTMLElement>('path')
const current = computed(() => props.frames.find(frame => frame.active))
watch([path, () => props.focusedKey, () => current.value?.key, () => props.overview], () => {
  const row = path.value
  const button = row?.querySelector<HTMLElement>('[aria-pressed="true"]') ?? row?.querySelector<HTMLElement>('[aria-current="step"]')
  if (row && button) {
    if (button.offsetLeft < row.scrollLeft)
      row.scrollLeft = button.offsetLeft
    else if (button.offsetLeft + button.offsetWidth > row.scrollLeft + row.clientWidth)
      row.scrollLeft = button.offsetLeft + button.offsetWidth - row.clientWidth
  }
}, { flush: 'post' })
</script>

<template>
  <header class="scope-toolbar">
    <div class="toolbar-group" role="group" aria-label="Call view">
      <button type="button" class="view-button" :aria-pressed="!overview && (!current || focusedKey === current.key)" @click="$emit('follow')">
        Active call
      </button>
      <button type="button" class="view-button" :aria-pressed="overview" @click="$emit('overview')">
        All calls
      </button>
    </div>
    <div class="toolbar-group" role="group" aria-label="Scope layout">
      <button type="button" class="icon-btn" aria-label="Zoom out" title="Zoom out" @click="$emit('zoomOut')">
        <span class="i-carbon-zoom-out" aria-hidden="true" />
      </button>
      <button type="button" class="icon-btn" aria-label="Zoom in" title="Zoom in" @click="$emit('zoomIn')">
        <span class="i-carbon-zoom-in" aria-hidden="true" />
      </button>
      <button type="button" class="icon-btn" aria-label="Reset scope layout" title="Reset scope layout" @click="$emit('reset')">
        <span class="i-carbon-reset" aria-hidden="true" />
      </button>
    </div>
    <nav v-if="frames.length > 1" ref="path" class="call-path" aria-label="Call stack">
      <template v-for="(frame, index) in frames" :key="frame.key">
        <span v-if="index" class="i-carbon-chevron-right" aria-hidden="true" />
        <button
          type="button" class="call" :aria-pressed="!overview && frame.key === focusedKey"
          :aria-current="frame.active ? 'step' : undefined" @click="$emit('focusCall', frame.key)"
        >
          <span v-if="frame.active" aria-hidden="true">●</span>
          {{ frame.label }}
        </button>
      </template>
    </nav>
    <span v-if="status" class="status">{{ status }}</span>
  </header>
</template>

<style scoped>
.scope-toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 4px;
  padding: 6px 8px;
  border-block-end: 1px solid #9ca3af40;
  color: #475569;
  font-size: 0.75rem;
}
.toolbar-group {
  flex-wrap: wrap;
}
.call-path {
  position: relative;
  flex: 1 0 100%;
  display: flex;
  align-items: center;
  gap: 4px;
  min-inline-size: 0;
  overflow-x: auto;
  scrollbar-width: thin;
}
.call-path > * {
  flex-shrink: 0;
}
.view-button,
.call {
  padding-inline: 8px;
  min-block-size: 30px;
  border-radius: 5px;
  white-space: nowrap;
}
.call {
  font: 0.75rem monospace;
  border-block-end: 2px solid transparent;
}
button:focus-visible {
  outline: 2px solid var(--access-write);
  outline-offset: -2px;
}
button:hover {
  background: #9ca3af25;
}
.call[aria-pressed='true'] {
  border-block-end-color: currentColor;
}
.view-button[aria-pressed='true'],
.call[aria-current='step'] {
  color: var(--access-read);
  background: #4d93751c;
  font-weight: 600;
}
.dark .scope-toolbar {
  color: #cbd5e1;
}
.status {
  flex-basis: 100%;
  padding-inline: 6px;
}
@media (pointer: coarse) {
  button {
    min-inline-size: 44px;
    min-block-size: 44px;
  }
  .view-button,
  .call {
    min-block-size: 44px;
    padding-inline: 5px;
  }
}
</style>
