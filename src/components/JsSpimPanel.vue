<script setup lang="ts">
import { computed } from 'vue'
import { JSSPIM_REGISTER_NAMES } from '~/composables/adapters/jsspim'
import { useActiveAdapter } from '~/composables/adapters/registry'
import { useStepHighlights } from '~/composables/useStepHighlights'

const adapter = useActiveAdapter()
const { lastStepRegisters } = useStepHighlights()

const DATA_SEG_START = 0x10000000
const STACK_TOP = 0x80000000

interface MemRow { addr: number, hex: string[] }

/** Build a list of 16-byte rows for a given address range, skipping rows
 *  that are entirely zero (those are uninitialized SPIM memory we don't
 *  need to display). Reads through `query.readByte` so this works with
 *  whatever adapter is active. */
function buildRows(start: number, end: number, maxRows: number): MemRow[] {
  const rows: MemRow[] = []
  const q = adapter.value.query
  for (let a = start; a < end && rows.length < maxRows; a += 16) {
    const hex: string[] = []
    let nonZero = false
    for (let i = 0; i < 16; i++) {
      const b = q.readByte(a + i) ?? 0
      hex.push(b.toString(16).padStart(2, '0'))
      if (b !== 0)
        nonZero = true
    }
    if (nonZero)
      rows.push({ addr: a, hex })
  }
  return rows
}

/** Data segment rows: scan the first 4KB for non-empty 16-byte chunks. */
const dataRows = computed<MemRow[]>(() => {
  void adapter.value.version.value
  return buildRows(DATA_SEG_START, DATA_SEG_START + 4096, 16)
})

/** Stack rows: starting from the lowest 16-byte boundary at-or-below $sp,
 *  walk upward toward STACK_TOP. SPIM keeps the stack tight, so 32 rows is
 *  more than enough for the templates we ship. */
const stackRows = computed<MemRow[]>(() => {
  void adapter.value.version.value
  let sp = STACK_TOP
  try {
    sp = adapter.value.query.readRegister('$sp')
  }
  catch { /* not loaded */ }
  if (!sp || sp >= STACK_TOP)
    return []
  const start = sp & ~0xF
  return buildRows(start, STACK_TOP, 32)
})

/** Register rows. JsSpim's `getGeneralRegVals` returns an Int32Array indexed
 *  R0..R31 in our $zero..$ra ordering — see GENERAL_REG_NAMES in the
 *  adapter. */
const registerRows = computed(() => {
  void adapter.value.version.value
  const { reads, writes } = lastStepRegisters.value
  return JSSPIM_REGISTER_NAMES.map((name) => {
    let v = 0
    try {
      v = adapter.value.query.readRegister(name)
    }
    catch { /* pre-load */ }
    return {
      name,
      hex: `0x${(v >>> 0).toString(16).padStart(8, '0')}`,
      dec: v.toString(10),
      read: reads.has(name),
      written: writes.has(name),
    }
  })
})

const pcHex = computed(() => {
  void adapter.value.version.value
  try {
    const pc = adapter.value.query.readRegister('$pc')
    return `0x${(pc >>> 0).toString(16).padStart(8, '0')}`
  }
  catch {
    return ''
  }
})

const halted = computed(() => adapter.value.state.halted)
const error = computed(() => adapter.value.state.error)
</script>

<template>
  <div class="h-full flex gap-2 p-2" data-testid="jsspim-panel">
    <!-- Memory column: data segment + stack, hex-dump style. Only rows with
         non-zero content render — SPIM zero-fills uninitialized memory and
         showing it would be 1.7GB of zeros. -->
    <div class="min-h-0 flex flex-1 flex-col border border-gray-200 rounded-lg dark:border-gray-800">
      <div class="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-gray-200 rounded-t-lg bg-gray-50 px-2 py-1.5 dark:border-gray-700 dark:bg-gray-900">
        <span class="text-[10px] text-gray-500 font-semibold tracking-wide uppercase dark:text-gray-400">
          Memory
        </span>
      </div>
      <div class="scrollbar-hidden min-h-0 flex-1 overflow-y-auto px-2 py-1 text-[10.5px] font-mono">
        <div class="text-[9px] text-gray-500 tracking-wide uppercase dark:text-gray-400">
          .data ({{ dataRows.length }} {{ dataRows.length === 1 ? 'row' : 'rows' }})
        </div>
        <div v-if="dataRows.length === 0" class="text-gray-400 italic dark:text-gray-600">
          (empty)
        </div>
        <div v-for="row in dataRows" :key="`d-${row.addr}`" class="flex gap-2">
          <span class="shrink-0 text-gray-500 dark:text-gray-400">0x{{ row.addr.toString(16).padStart(8, '0') }}</span>
          <span class="text-gray-700 dark:text-gray-300">{{ row.hex.join(' ') }}</span>
        </div>

        <div class="mt-2 text-[9px] text-gray-500 tracking-wide uppercase dark:text-gray-400">
          stack ({{ stackRows.length }} {{ stackRows.length === 1 ? 'row' : 'rows' }})
        </div>
        <div v-if="stackRows.length === 0" class="text-gray-400 italic dark:text-gray-600">
          (empty)
        </div>
        <div v-for="row in stackRows" :key="`s-${row.addr}`" class="flex gap-2">
          <span class="shrink-0 text-gray-500 dark:text-gray-400">0x{{ row.addr.toString(16).padStart(8, '0') }}</span>
          <span class="text-gray-700 dark:text-gray-300">{{ row.hex.join(' ') }}</span>
        </div>
      </div>
    </div>

    <!-- Register column. -->
    <div class="min-h-0 flex flex-1 flex-col border border-gray-200 rounded-lg dark:border-gray-800">
      <div class="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-gray-200 rounded-t-lg bg-gray-50 px-2 py-1.5 dark:border-gray-700 dark:bg-gray-900">
        <span class="text-[10px] text-gray-500 font-semibold tracking-wide uppercase dark:text-gray-400">
          MIPS (SPIM) Registers
        </span>
        <div class="flex items-center gap-1.5 text-[10px] text-gray-600 font-mono dark:text-gray-400">
          <span v-if="pcHex">PC={{ pcHex }}</span>
          <span v-if="halted" class="rounded bg-gray-200 px-1.5 py-0.5 text-[9px] text-gray-600 tracking-wide uppercase dark:bg-gray-700 dark:text-gray-300">halted</span>
        </div>
      </div>

      <div v-if="error" class="border-b border-red-200 bg-red-50 px-2 py-1 text-[11px] text-red-700 dark:border-red-900/40 dark:bg-red-900/10 dark:text-red-300">
        {{ error.message }}
      </div>

      <div class="scrollbar-hidden min-h-0 flex-1 overflow-y-auto px-2 py-1">
        <table class="w-full text-[11px] font-mono">
          <thead>
            <tr class="text-left text-gray-500 dark:text-gray-400">
              <th class="py-0.5">
                Name
              </th>
              <th class="py-0.5">
                Hex
              </th>
              <th class="py-0.5 text-right">
                Dec
              </th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="r in registerRows"
              :key="r.name"
              :data-testid="`spim-register-row-${r.name}`"
              :data-access="r.written ? 'write' : (r.read ? 'read' : '')"
              class="border-t border-gray-200/50 text-gray-700 transition-colors dark:border-gray-800/50 dark:text-gray-300"
              :class="[
                r.written ? 'bg-blue-500/15 dark:bg-blue-500/20' : '',
                !r.written && r.read ? 'bg-green-500/10 dark:bg-green-500/15' : '',
              ]"
            >
              <td class="py-0.5">
                {{ r.name }}
              </td>
              <td class="py-0.5">
                {{ r.hex }}
              </td>
              <td class="py-0.5 text-right">
                {{ r.dec }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>
</template>
