<script setup lang="ts">
import { useTemplateRef } from 'vue'
import { useMonacoEditor } from '~/composables/useMonacoEditor'

defineProps<{
  /** Where to render the editor. When null/undefined, the editor stays
   *  at its declared position (so it survives transitions where no
   *  layout slot is yet available). */
  target?: HTMLElement | null
}>()

const code = defineModel<string>('code', { required: true })
const container = useTemplateRef<HTMLDivElement>('container')
const api = useMonacoEditor({ container, code })

defineExpose(api)
</script>

<template>
  <Teleport :to="target ?? 'body'" :disabled="!target">
    <div ref="container" class="min-h-0 flex-1" />
  </Teleport>
</template>
