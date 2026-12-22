<script setup lang="ts">
import type { LanguageSession } from '~/language-support/definition'
import { computed } from 'vue'

defineProps<{
  running: boolean
  canStepBack: boolean | null
  seeking: boolean
  position: number
  status: LanguageSession['status']['value']
}>()
defineEmits<{
  reset: []
  stepBack: []
  run: []
  pause: []
  step: []
}>()
const speedMs = defineModel<number>('speedMs', { required: true })
const speedLabel = computed(() => {
  const ms = speedMs.value
  if (ms <= 100)
    return 'fastest'
  if (ms <= 300)
    return 'fast'
  if (ms <= 600)
    return 'med'
  if (ms <= 1000)
    return 'slow'
  return 'slowest'
})
</script>

<template>
  <div class="hidden items-center gap-1.5 sm:flex">
    <span class="text-[10px] text-gray-500 font-mono uppercase dark:text-gray-400">{{ speedLabel }}</span>
    <input
      :value="1550 - speedMs"
      type="range"
      min="50"
      max="1500"
      step="50"
      class="w-16"
      title="Simulation speed"
      aria-label="Simulation speed"
      @input="speedMs = 1550 - Number(($event.target as HTMLInputElement).value)"
    >
  </div>

  <div class="toolbar-group" :aria-busy="seeking">
    <button data-testid="btn-reset" class="icon-btn" title="Reset" aria-label="Reset" @click="$emit('reset')">
      <div class="i-carbon-reset" />
    </button>
    <button
      v-if="canStepBack !== null"
      data-testid="btn-step-back" class="icon-btn" title="Step Back" aria-label="Step Back"
      :disabled="!canStepBack" @click="$emit('stepBack')"
    >
      <div class="i-carbon-skip-back-filled" />
    </button>
    <button v-if="running" data-testid="btn-pause" class="icon-btn" title="Pause" aria-label="Pause" @click="$emit('pause')">
      <div class="i-carbon-pause-filled text-vitesse" />
    </button>
    <button v-else data-testid="btn-run" class="icon-btn" title="Run" aria-label="Run" :disabled="seeking" @click="$emit('run')">
      <div class="i-carbon-play-filled" />
    </button>
    <button
      data-testid="btn-step" :data-step="position" :data-ready="status === 'ready'" :data-status="status"
      class="icon-btn" title="Step" aria-label="Step" :disabled="seeking" @click="$emit('step')"
    >
      <div class="i-carbon-skip-forward-filled" />
    </button>
  </div>
</template>
