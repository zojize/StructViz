<script setup lang="ts">
defineProps<{
  error: { message: string, line?: number } | null
}>()

const emit = defineEmits<{
  close: []
}>()
</script>

<template>
  <Transition
    enter-active-class="transition-all duration-250 ease-out"
    enter-from-class="translate-y-full opacity-0"
    leave-active-class="transition-all duration-200 ease-in"
    leave-to-class="translate-y-full opacity-0"
  >
    <div
      v-if="error"
      role="alert"
      class="mx-2 mb-2 flex items-start gap-2 border border-accent-rose/20 rounded-lg bg-accent-rose/10 px-3 py-2"
    >
      <div class="i-carbon-warning-alt mt-0.5 shrink-0 text-accent-rose" />
      <div class="min-w-0 flex-1">
        <p class="text-xs text-accent-rose font-medium">
          {{ error.message }}
        </p>
        <p v-if="error.line" class="mt-0.5 text-[10px] text-accent-rose/60 font-mono">
          line {{ error.line }}
        </p>
      </div>
      <button aria-label="Dismiss error" class="shrink-0 text-accent-rose/60 hover:text-accent-rose" @click="emit('close')">
        <div class="i-carbon-close text-xs" />
      </button>
    </div>
  </Transition>
</template>
