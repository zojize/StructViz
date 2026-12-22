<script setup lang="ts">
defineProps<{ languages: readonly { id: string, displayName: string }[] }>()
const value = defineModel<string>({ required: true })
</script>

<template>
  <select v-model="value" aria-label="Programming language" class="border border-gray-300 rounded bg-transparent px-2 py-1 text-sm dark:border-gray-700">
    <option v-for="language in languages" :key="language.id" :value="language.id">
      {{ language.displayName }}
    </option>
  </select>
</template>
