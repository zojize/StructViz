<!-- src/components/DisassemblyView.vue -->
<script setup lang="ts">
import { computed, useTemplateRef, watch } from 'vue'
import { useActiveAdapter } from '~/language-support/injection'

const adapter = useActiveAdapter()

const rows = computed(() => {
  // `state.pc` and the disassembly lens both self-tap the adapter version.
  const pc = adapter.value.state.pc
  if (pc === null)
    return []
  const win = adapter.value.disassembly?.window(pc >>> 0, 12, 12) ?? []
  return win.map(e => ({ ...e, current: e.address === (pc >>> 0) }))
})

const host = useTemplateRef<HTMLElement>('host')
watch([host, rows], () => {
  const pane = host.value
  const current = pane?.querySelector<HTMLElement>('[aria-current="step"]')
  if (pane && current)
    pane.scrollTop = current.offsetTop + (current.offsetHeight - pane.clientHeight) / 2
}, { flush: 'post' })
</script>

<template>
  <div
    ref="host" role="region" aria-label="Disassembly" data-testid="disassembly-view"
    class="relative h-full flex flex-col overflow-y-auto px-2 py-1.5 text-[11px] font-mono"
  >
    <div class="mb-1 shrink-0 text-[10px] text-gray-500 font-semibold tracking-wide uppercase dark:text-gray-400">
      Disassembly
    </div>
    <div
      v-if="rows.length === 0"
      class="flex flex-1 items-center justify-center text-sm text-gray-400 dark:text-gray-500"
    >
      Step or run to see the instruction stream
    </div>
    <div
      v-for="r in rows"
      :key="r.address"
      :data-current="r.current || undefined"
      :aria-current="r.current ? 'step' : undefined"
      class="shrink-0 whitespace-pre px-1 py-0.5"
      :class="r.current
        ? 'rounded bg-yellow-500/15 text-gray-900 dark:text-gray-100'
        : 'text-gray-600 dark:text-gray-400'"
    >
      {{ r.text }}
    </div>
  </div>
</template>
