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
      class="mx-2 mb-2 flex items-start gap-2 border border-accent-rose/20 rounded-lg bg-accent-rose/10 px-3 py-2 text-rose-800 dark:text-rose-200"
    >
      <div class="i-carbon-warning-alt mt-0.5 shrink-0" />
      <div class="min-w-0 flex-1">
        <p class="text-xs font-medium">
          {{ error.message }}
        </p>
        <p v-if="error.line" class="mt-0.5 text-[11px] font-mono">
          line {{ error.line }}
        </p>
      </div>
      <button
        type="button" aria-label="Dismiss error"
        class="inline-grid h-6 w-6 shrink-0 cursor-pointer place-items-center rounded hover:bg-rose-500/10"
        @click="emit('close')"
      >
        <div class="i-carbon-close text-sm" />
      </button>
    </div>
  </Transition>
</template>

<style scoped>
button:focus-visible {
  outline: 2px solid currentColor;
  outline-offset: 1px;
}
@media (pointer: coarse) {
  button {
    min-inline-size: 44px;
    min-block-size: 44px;
  }
}
</style>
