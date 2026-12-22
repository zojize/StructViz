<script setup lang="ts">
import type { PaneData } from 'splitpanes'
import { Splitpanes } from 'splitpanes'
import { nextTick, useTemplateRef } from 'vue'

const props = defineProps<{ label: string | readonly string[] }>()
const split = useTemplateRef<InstanceType<typeof Splitpanes>>('split')

// Splitpanes owns keyboard input and recreates each separator as panes change.
// Report the same percentage position that the arrow keys adjust.
async function sync({ panes }: { panes: PaneData[] }) {
  await nextTick()
  const root = split.value?.$el as HTMLElement | undefined
  let position = 0
  root?.querySelectorAll<HTMLElement>(':scope > [role="separator"]').forEach((element, index) => {
    if (!panes[index])
      return
    position += panes[index].size
    const label = typeof props.label === 'string' ? props.label : props.label[index]
    if (label)
      element.setAttribute('aria-label', label)
    element.setAttribute('aria-valuenow', String(Math.round(position)))
    element.setAttribute('aria-valuemin', String(Math.round(panes.slice(0, index + 1).reduce((sum, pane) => sum + pane.min, 0))))
    element.setAttribute('aria-valuemax', String(Math.round(100 - panes.slice(index + 1).reduce((sum, pane) => sum + pane.min, 0))))
  })
}
</script>

<template>
  <Splitpanes ref="split" @ready="sync" @resize="sync" @resized="sync" @pane-add="sync" @pane-remove="sync">
    <slot />
  </Splitpanes>
</template>
