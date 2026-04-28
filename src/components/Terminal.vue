<script setup lang="ts">
import { computed, nextTick, useTemplateRef, watch } from 'vue'
import { useActiveAdapter } from '~/composables/adapters/registry'

defineEmits<{
  close: []
}>()

const adapter = useActiveAdapter()

/** Stdout from the active adapter. cpp/mips-subset return '' so the
 *  terminal stays empty for them; the user can still see the panel
 *  exists. */
const stdout = computed(() => adapter.value.state.stdout)
const error = computed(() => adapter.value.state.error)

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
    <div class="flex shrink-0 items-center justify-between gap-1.5 border-b border-gray-200 rounded-t-lg bg-gray-50 px-2 py-1 dark:border-gray-700 dark:bg-gray-900">
      <div class="flex items-center gap-1.5">
        <div class="i-carbon-terminal h-3.5 w-3.5 text-gray-500 dark:text-gray-400" />
        <span class="text-[10px] text-gray-500 font-semibold tracking-wide uppercase dark:text-gray-400">
          Terminal
        </span>
      </div>
      <button
        data-testid="terminal-close"
        class="i-carbon-close h-3.5 w-3.5 cursor-pointer text-gray-400 hover:text-gray-700 dark:hover:text-gray-300"
        title="Hide terminal"
        @click="$emit('close')"
      />
    </div>
    <div
      ref="scroller"
      class="min-h-0 flex-1 overflow-auto whitespace-pre-wrap bg-gray-100 px-2 py-1 text-[11.5px] text-gray-700 leading-snug font-mono dark:bg-gray-800 dark:text-gray-300"
    >
      <span v-if="stdout">{{ stdout }}</span>
      <span v-else class="text-gray-400 italic dark:text-gray-600">(no output yet)</span>
      <div v-if="error" class="mt-2 border-l-2 border-accent-rose/60 pl-2 text-accent-rose">
        {{ error.message }}
      </div>
    </div>
  </div>
</template>
