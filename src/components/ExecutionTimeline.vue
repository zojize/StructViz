<script setup lang="ts">
import type { ExecutionHistory } from '~/language-support/contract/adapter'
import { useEventListener } from '@vueuse/core'
import { computed, shallowRef, watch } from 'vue'

const props = defineProps<{
  history: Pick<ExecutionHistory, 'firstStep' | 'lastStep' | 'position'>
  ready: boolean
  pendingStep?: number
}>()
const emit = defineEmits<{
  pause: []
  seek: [step: number]
}>()

const preview = shallowRef<number>()
let cancelled = false
const displayed = computed(() => preview.value ?? props.pendingStep ?? props.history.position)
const span = computed(() => props.history.lastStep - props.history.firstStep)
const progress = computed(() => span.value ? (displayed.value - props.history.firstStep) / span.value : 0)

function begin(event: PointerEvent) {
  if (event.button !== 0)
    return
  cancelled = false
  preview.value = displayed.value
  emit('pause')
}

function updatePreview(event: Event) {
  const input = event.currentTarget as HTMLInputElement
  // A native slider can keep moving after Escape until the pointer is up.
  if (cancelled)
    input.valueAsNumber = displayed.value
  else
    preview.value = input.valueAsNumber
}

// Release and change can both fire. Consume the preview just once.
function commit() {
  cancelled = false
  const step = preview.value
  preview.value = undefined
  if (step !== undefined && step !== displayed.value)
    emit('seek', step)
}

function cancel() {
  if (preview.value === undefined)
    return
  cancelled = true
  preview.value = undefined
}

// WebKit can send pointercancel when taking over a native touch slider,
// then touchend without change. Use touchcancel for an interrupted touch.
function onPointerCancel(event: PointerEvent) {
  if (event.pointerType !== 'touch')
    cancel()
}

// WebKit does not focus the range on pointer down.
useEventListener(window, 'keydown', (event) => {
  if (event.key === 'Escape')
    cancel()
  else
    cancelled = false
})
useEventListener(window, 'blur', cancel)
watch([
  () => props.history,
  () => props.history.position,
  () => props.history.firstStep,
  () => props.history.lastStep,
  () => props.ready,
], cancel)
</script>

<template>
  <div
    class="execution-timeline flex items-center gap-2"
    :aria-busy="pendingStep !== undefined"
    :style="{ '--progress': `${progress * 100}%` }"
  >
    <input
      type="range"
      aria-label="Execution timeline"
      :aria-valuetext="`Step ${displayed} of ${history.lastStep}`"
      :min="history.firstStep"
      :max="history.lastStep"
      :value="displayed"
      :disabled="!ready || !span"
      step="1"
      class="min-w-0 flex-1"
      @pointerdown="begin"
      @input="updatePreview"
      @change="commit"
      @pointerup="commit"
      @pointercancel="onPointerCancel"
      @touchend="commit"
      @touchcancel="cancel"
    >
    <span class="step-count text-xs text-gray-500 font-mono dark:text-gray-400" aria-hidden="true">
      <span class="text-gray-700 dark:text-gray-200">{{ displayed }}</span>
      /
      <span>{{ history.lastStep }}</span>
    </span>
  </div>
</template>

<style scoped>
.step-count {
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  gap: 0.5ch;
  white-space: nowrap;
}
.step-count > :first-child {
  text-align: right;
}
</style>
