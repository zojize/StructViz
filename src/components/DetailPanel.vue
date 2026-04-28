<script setup lang="ts">
import type { Allocation, CppType } from '~/composables/interpreter/types'
import FieldTable from '~/components/FieldTable.vue'

defineProps<{
  selectedAddress: number | null
  /** Resolved allocation for the selected address; null when the click landed
   *  outside any live allocation (raw bytes case). */
  selectedAlloc: Allocation | null
  /** CppType derived from selectedAlloc's layout; null when no alloc. */
  selectedType: CppType | null
  /** When clicking a struct field's byte, the byte-level detail (address +
   *  value + path + leafType) so FieldTable can highlight that row. Null
   *  when the click selected the allocation root. */
  selectedByteDetail: {
    address: number
    byte: number
    path: (string | number)[]
    leafType: CppType
    isPadding: boolean
  } | null
  /** Raw byte info — used when no live allocation backs the address (MIPS
   *  sw target without a typed allocation, dead bytes, etc.). */
  selectedRawByte: { address: number, byte: number, isWritten: boolean } | null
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
      v-if="selectedAlloc && selectedType"
      :address="selectedAddress!"
      :type="selectedType!"
      :changed-addresses="changedAddresses"
      :byte-detail="selectedByteDetail"
      @navigate="emit('navigate', $event)"
    />
    <dl v-else-if="selectedRawByte" class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs text-gray-700 font-mono dark:text-gray-300">
      <dt class="text-gray-500 dark:text-gray-400">
        Address
      </dt>
      <dd>0x{{ selectedRawByte.address.toString(16).padStart(4, '0') }}</dd>
      <dt class="text-gray-500 dark:text-gray-400">
        Hex
      </dt>
      <dd>0x{{ selectedRawByte.byte.toString(16).padStart(2, '0') }}</dd>
      <dt class="text-gray-500 dark:text-gray-400">
        Dec
      </dt>
      <dd>{{ selectedRawByte.byte }}</dd>
      <dt class="text-gray-500 dark:text-gray-400">
        Bin
      </dt>
      <dd>{{ selectedRawByte.byte.toString(2).padStart(8, '0') }}</dd>
      <dt class="text-gray-500 dark:text-gray-400">
        Status
      </dt>
      <dd>{{ selectedRawByte.isWritten ? 'written' : 'uninitialized' }}</dd>
    </dl>
  </div>
</template>
