<script setup lang="ts">
import { toRef, useTemplateRef } from 'vue'
import { useMonacoEditor } from '~/composables/useMonacoEditor'

const props = defineProps<{
  /** Where to render the editor. When null/undefined, the editor stays
   *  at its declared position (so it survives transitions where no
   *  layout slot is yet available). */
  target?: HTMLElement | null
  /** Monaco language id supplied by the active language definition. */
  lang: string
  documentKey: string
}>()

const code = defineModel<string>('code', { required: true })
const container = useTemplateRef<HTMLDivElement>('container')
const api = useMonacoEditor({
  container,
  code,
  language: toRef(() => props.lang),
  documentKey: toRef(() => props.documentKey),
})

defineExpose(api)
</script>

<template>
  <Teleport :to="target ?? 'body'" :disabled="!target">
    <div ref="container" class="min-h-0 flex-1" />
  </Teleport>
</template>
