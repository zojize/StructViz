<!-- src/components/LanguageSwitcher.vue -->
<script setup lang="ts">
import { computed } from 'vue'

export type Language = 'cpp' | 'mips' | 'javascript'

const props = defineProps<{ modelValue: Language }>()
const emit = defineEmits<{ 'update:modelValue': [value: Language] }>()

const value = computed({
  get: () => props.modelValue,
  set: v => emit('update:modelValue', v),
})
</script>

<template>
  <select v-model="value" class="border border-gray-300 rounded bg-transparent px-2 py-1 text-sm dark:border-gray-700">
    <option value="cpp">
      C++
    </option>
    <option value="mips">
      MIPS
    </option>
    <option value="javascript">
      JavaScript
    </option>
  </select>
</template>
