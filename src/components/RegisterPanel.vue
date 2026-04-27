<!-- src/components/RegisterPanel.vue -->
<script setup lang="ts">
import type { MemoryManager } from '~/composables/interpreter/memory'
import { computed } from 'vue'

const props = defineProps<{
  memory: MemoryManager
  /** Reactivity tap — pass space.version so changes re-render. */
  version: number
  /** Current program counter (instruction index). Optional — omit to hide. */
  pc?: number
  /** Source line corresponding to the current PC. Shown alongside PC when provided. */
  currentLine?: number
  /** Stdout buffer from print syscalls. Optional — omit to hide. */
  stdout?: string
  /** Whether the program has halted (syscall 10). Used for status badge. */
  halted?: boolean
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
    <div class="mb-2 flex items-baseline justify-between">
      <h3 class="text-sm font-semibold">
        Registers
      </h3>
      <div v-if="pc !== undefined" class="flex items-center gap-2 text-[11px] text-gray-600 font-mono dark:text-gray-400">
        <span>PC = {{ pc }}<span v-if="currentLine !== undefined" class="text-gray-400 dark:text-gray-500"> &middot; line {{ currentLine }}</span></span>
        <span v-if="halted" class="rounded bg-gray-200 px-1.5 py-0.5 text-[10px] text-gray-600 tracking-wide uppercase dark:bg-gray-700 dark:text-gray-300">halted</span>
      </div>
    </div>

    <div v-if="stdout" class="mb-3 whitespace-pre-wrap border border-gray-200 rounded bg-gray-50 px-2 py-1 text-xs font-mono dark:border-gray-800 dark:bg-gray-900/50">
      <div class="text-[10px] text-gray-500 tracking-wide uppercase">
        stdout
      </div>
      <div>{{ stdout }}</div>
    </div>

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
