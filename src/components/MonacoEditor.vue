<script setup lang="ts">
import { toRef, useTemplateRef } from 'vue'
import { useMonacoEditor } from '~/composables/useMonacoEditor'

const props = defineProps<{
  /** Where to render the editor. When null/undefined, the editor stays
   *  at its declared position (so it survives transitions where no
   *  layout slot is yet available). */
  target?: HTMLElement | null
  /** Source language for syntax highlighting. Defaults to 'cpp'. */
  lang?: 'cpp' | 'mips' | 'javascript'
}>()

const code = defineModel<string>('code', { required: true })
const container = useTemplateRef<HTMLDivElement>('container')
const api = useMonacoEditor({ container, code, language: toRef(() => props.lang ?? 'cpp') })

defineExpose(api)
</script>

<template>
  <Teleport :to="target ?? 'body'" :disabled="!target">
    <div ref="container" class="min-h-0 flex-1" />
  </Teleport>
</template>
