<script setup lang="ts">
import type { ValueNode } from '~/composables/adapters/values'
import FieldTable from '~/components/FieldTable.vue'
import { formatSymbol } from '~/composables/interpreter/helpers'

defineProps<{
  selectedAddress: number | null
  /** Root value node for the selected address; null when the click landed
   *  outside any live allocation (raw bytes case) or the language has no
   *  values lens (MIPS). */
  selectedNode: ValueNode | null
  /** When clicking a struct field's byte, the byte-level detail (address +
   *  value + path + type) so FieldTable can highlight that row. Null
   *  when the click selected the allocation root. */
  selectedByteDetail: {
    address: number
    byte: number
    path: readonly (string | number)[]
    typeLabel: string
    isPadding: boolean
    /** Nearest in-scope symbol owning this address (cpp only, from the
     *  symbols lens); null when none — MIPS or a heap byte (anonymous root). */
    symbol: { name: string, offset: number } | null
  } | null
  /** Raw byte info — used when no live allocation backs the address (MIPS
   *  sw target without a typed allocation, dead bytes, etc.). */
  selectedRawByte: {
    address: number
    byte: number
    isWritten: boolean
    /** Containing 4-byte word (register machines only); null when any byte
     *  in the word is unreadable or the active adapter has no registers. */
    word: { base: number, hex: string, int: number } | null
    /** Nearest in-scope symbol owning this address (cpp only, from the
     *  symbols lens); null when none — MIPS, a heap byte, or a byte outside
     *  any declared variable. */
    symbol: { name: string, offset: number } | null
  } | null
  changedAddresses: ReadonlySet<number>
}>()

const emit = defineEmits<{
  navigate: [address: number]
  close: []
}>()
</script>

<template>
  <div class="flex flex-col">
    <div class="mb-1.5 flex items-center justify-between">
      <span class="text-[10px] text-gray-500 tracking-wide uppercase">Detail</span>
      <button
        data-testid="detail-close"
        class="i-mdi-close h-4 w-4 cursor-pointer text-gray-400 hover:text-gray-600 dark:hover:text-gray-300"
        title="Close"
        @click="emit('close')"
      />
    </div>
    <FieldTable
      v-if="selectedNode"
      :node="selectedNode"
      :changed-addresses="changedAddresses"
      :byte-detail="selectedByteDetail"
      @navigate="emit('navigate', $event)"
    />
    <!-- Raw-byte view: byte sits outside any live allocation. Mirrors the
         "Byte detail" banner inside FieldTable so clicking allocated vs
         uninitialized bytes doesn't visually whiplash. -->
    <div v-else-if="selectedRawByte" class="rounded bg-gray-100 p-2 text-xs font-mono dark:bg-gray-800">
      <div class="mb-1 text-[10px] text-gray-500 tracking-wide uppercase dark:text-gray-400">
        Byte detail
      </div>
      <dl class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
        <dt class="text-gray-500 dark:text-gray-400">
          address
        </dt>
        <dd class="text-orange-600 font-semibold dark:text-orange-300">
          0x{{ selectedRawByte.address.toString(16).padStart(4, '0') }}
        </dd>
        <template v-if="selectedRawByte.symbol">
          <dt class="text-gray-500 dark:text-gray-400">
            symbol
          </dt>
          <dd class="text-gray-700 dark:text-gray-300">
            {{ formatSymbol(selectedRawByte.symbol) }}
          </dd>
        </template>
        <dt class="text-gray-500 dark:text-gray-400">
          raw byte
        </dt>
        <dd>
          <span class="text-orange-600 font-semibold dark:text-orange-300">
            0x{{ selectedRawByte.byte.toString(16).padStart(2, '0') }}
          </span>
          <span class="ml-1 text-gray-400 dark:text-gray-500">({{ selectedRawByte.byte }})</span>
        </dd>
        <dt class="text-gray-500 dark:text-gray-400">
          binary
        </dt>
        <dd class="text-gray-700 dark:text-gray-300">
          {{ selectedRawByte.byte.toString(2).padStart(8, '0') }}
        </dd>
        <template v-if="selectedRawByte.word">
          <dt class="text-gray-500 dark:text-gray-400">
            word @0x{{ selectedRawByte.word.base.toString(16) }}
          </dt>
          <dd class="text-gray-700 dark:text-gray-300">
            {{ selectedRawByte.word.hex }}
            <span class="ml-1 text-gray-400 dark:text-gray-500">({{ selectedRawByte.word.int }})</span>
          </dd>
        </template>
        <dt class="text-gray-500 dark:text-gray-400">
          status
        </dt>
        <dd class="text-gray-700 dark:text-gray-300">
          <span v-if="selectedRawByte.isWritten">written</span>
          <span v-else class="text-gray-400 italic dark:text-gray-500">uninitialized</span>
        </dd>
      </dl>
    </div>
  </div>
</template>
