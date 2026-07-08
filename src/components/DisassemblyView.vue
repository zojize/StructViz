<!-- src/components/DisassemblyView.vue -->
<script setup lang="ts">
import { computed, nextTick, useTemplateRef, watch } from 'vue'
import { useActiveAdapter } from '~/composables/adapters/registry'

const adapter = useActiveAdapter()

const rows = computed(() => {
  // eslint-disable-next-line ts/no-unused-expressions
  adapter.value.version.value
  const pc = adapter.value.state.pc
  if (pc === null)
    return []
  const win = adapter.value.query.disassembleWindow?.(pc >>> 0, 12, 12) ?? []
  return win.map(e => ({ ...e, current: e.address === (pc >>> 0) }))
})

const host = useTemplateRef<HTMLElement>('host')
watch(rows, () => {
  nextTick(() => {
    host.value?.querySelector('[data-current="true"]')?.scrollIntoView({ block: 'center' })
  })
})
</script>

<template>
  <div ref="host" class="h-full overflow-y-auto px-2 py-1.5 text-[11px] font-mono" data-testid="disassembly-view">
    <div class="mb-1 text-[10px] text-gray-500 font-semibold tracking-wide uppercase dark:text-gray-400">
      Disassembly
    </div>
    <div
      v-if="rows.length === 0"
      class="h-full flex items-center justify-center text-sm text-gray-400 dark:text-gray-500"
    >
      Step or run to see the instruction stream
    </div>
    <div
      v-for="r in rows"
      :key="r.address"
      :data-current="r.current || undefined"
      class="whitespace-pre px-1 py-0.5"
      :class="r.current
        ? 'rounded bg-yellow-500/15 text-gray-900 dark:text-gray-100'
        : 'text-gray-600 dark:text-gray-400'"
    >
      {{ r.text }}
    </div>
  </div>
</template>
