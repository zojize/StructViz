<!-- src/components/RegisterPanel.vue -->
<script setup lang="ts">
import type { MemoryManager } from '~/composables/interpreter/memory'
import { computed } from 'vue'

const props = defineProps<{
  memory: MemoryManager
  /** Reactivity tap — pass space.version so changes re-render. */
  version: number
}>()

const rows = computed(() => {
  // Read `version` to subscribe to mutations
  // eslint-disable-next-line ts/no-unused-expressions
  props.version
  const names = props.memory.space.registerNames
  if (!names)
    return []
  return names.map((name) => {
    const v = props.memory.readRegister(name)
    return {
      name,
      hex: `0x${(v >>> 0).toString(16).padStart(8, '0')}`,
      dec: v.toString(10),
    }
  })
})
</script>

<template>
  <div class="register-panel">
    <h3 class="mb-2 text-sm font-semibold">
      Registers
    </h3>
    <table class="w-full text-xs font-mono">
      <thead>
        <tr class="text-left text-gray-500">
          <th class="py-1">
            Name
          </th>
          <th class="py-1">
            Hex
          </th>
          <th class="py-1 text-right">
            Dec
          </th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="r in rows" :key="r.name" class="border-t border-gray-200/50 dark:border-gray-800/50">
          <td class="py-1">
            {{ r.name }}
          </td>
          <td class="py-1">
            {{ r.hex }}
          </td>
          <td class="py-1 text-right">
            {{ r.dec }}
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
