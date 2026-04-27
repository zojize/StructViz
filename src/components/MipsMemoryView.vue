<script setup lang="ts">
import type { MemoryManager } from '~/composables/interpreter/memory'
import { computed } from 'vue'

// A simple byte grid for MIPS execution. Renders only the addressable range
// that actually has writes (0..max written byte), grouped into 16-byte rows.
// Doesn't try to mirror the C++ MemoryMap's allocation/stack/heap split
// because those concepts don't apply to MIPS — the interpreter writes to
// flat memory via sw with computed offsets.

const props = defineProps<{
  memory: MemoryManager
  /** Reactivity tap so the grid re-renders on every step. */
  version: number
}>()

const BYTES_PER_ROW = 16

const rows = computed(() => {
  // Read the version to subscribe to mutations
  // eslint-disable-next-line ts/no-unused-expressions
  props.version
  const buf = props.memory.space.buffer
  // Find the highest non-zero byte; clamp to a sensible window so empty
  // arenas show at least one row of zeros (so the panel doesn't look broken).
  let highest = 0
  for (let i = buf.length - 1; i >= 0; i--) {
    if (buf[i] !== 0) {
      highest = i
      break
    }
  }
  const lastRow = Math.max(0, Math.floor(highest / BYTES_PER_ROW))
  const out: { addr: number, bytes: number[] }[] = []
  for (let r = 0; r <= lastRow; r++) {
    const base = r * BYTES_PER_ROW
    const bytes: number[] = []
    for (let i = 0; i < BYTES_PER_ROW; i++)
      bytes.push(buf[base + i])
    out.push({ addr: base, bytes })
  }
  return out
})

function fmtByte(b: number): string {
  return b.toString(16).padStart(2, '0')
}

function fmtAddr(a: number): string {
  return `0x${a.toString(16).padStart(4, '0')}`
}
</script>

<template>
  <div class="mips-memory-view">
    <h3 class="mb-2 text-sm font-semibold">
      Memory
    </h3>
    <div class="text-xs font-mono">
      <div v-if="rows.length === 0" class="text-gray-500">
        (empty — no bytes written)
      </div>
      <div
        v-for="row in rows"
        :key="row.addr"
        class="flex gap-3 border-t border-gray-200/50 py-0.5 dark:border-gray-800/50"
      >
        <div class="w-14 shrink-0 text-gray-500">
          {{ fmtAddr(row.addr) }}
        </div>
        <div class="flex flex-wrap gap-x-2">
          <span
            v-for="(b, i) in row.bytes"
            :key="i"
            :class="b === 0 ? 'text-gray-400 dark:text-gray-600' : ''"
          >{{ fmtByte(b) }}</span>
        </div>
      </div>
    </div>
  </div>
</template>
