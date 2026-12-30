<script setup lang="ts">
import { computed, nextTick, useId, useTemplateRef, watch } from 'vue'
import { useActiveAdapter } from '~/language-support/injection'

defineEmits<{
  close: []
}>()

const adapter = useActiveAdapter()

const stdout = computed(() => adapter.value.state.stdout)
const titleId = useId()
const scroller = useTemplateRef<HTMLElement>('scroller')

/** Auto-scroll to bottom on new output, like a real terminal. */
watch(stdout, () => {
  nextTick(() => {
    const el = scroller.value
    if (el)
      el.scrollTop = el.scrollHeight
  })
})
</script>

<template>
  <!-- Surface + accent colors mirror the rest of the app's panels (vitesse-
       derived); avoids the abrupt dark-on-light mismatch a true-terminal
       black background would create. -->
  <div class="h-full flex flex-col panel-border" data-testid="terminal-panel">
    <div class="flex shrink-0 items-center justify-between gap-1.5 border-b border-gray-200 rounded-t-lg bg-gray-50 px-2 dark:border-gray-700 dark:bg-gray-900 md:py-1">
      <div class="flex items-center gap-1.5">
        <div class="i-carbon-terminal h-3.5 w-3.5 text-gray-500 dark:text-gray-400" />
        <span :id="titleId" class="text-[10px] text-gray-500 font-semibold tracking-wide uppercase dark:text-gray-400">
          Terminal
        </span>
      </div>
      <button
        data-testid="terminal-close"
        class="inline-grid h-11 w-11 cursor-pointer place-items-center rounded text-gray-600 md:h-6 md:w-6 hover:bg-gray-500/10 dark:text-gray-300"
        title="Hide terminal"
        aria-label="Hide terminal"
        @click="$emit('close')"
      >
        <span class="i-carbon-close text-sm" />
      </button>
    </div>
    <div
      ref="scroller"
      role="region" :aria-labelledby="titleId" tabindex="0"
      class="min-h-0 flex-1 overflow-auto whitespace-pre-wrap bg-gray-100 px-2 py-1 text-[11.5px] text-gray-700 leading-snug font-mono dark:bg-gray-800 dark:text-gray-300"
    >
      <span>{{ stdout }}</span>
    </div>
  </div>
</template>
