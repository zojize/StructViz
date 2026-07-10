<script setup lang="ts">
import { Pane, Splitpanes } from 'splitpanes'
import { useTemplateRef } from 'vue'

defineProps<{
  terminalVisible: boolean
  showDetail: boolean
  /** Whether the active producer has a byte view. When false (the JS
   *  object-graph producer), the memory-map pane isn't mounted at all — the DS
   *  view takes the full column and the zero-region ByteMap (source of a
   *  Splitpanes "could not resize" warning) never renders. */
  hasMemory: boolean
}>()

const editorSlot = useTemplateRef<HTMLDivElement>('editor-slot')
defineExpose({ editorSlot })
</script>

<template>
  <Splitpanes class="min-h-0 flex-1">
    <!-- Left: Editor + integrated terminal. Terminal pane only renders
         after the program produces output or errors out — keeps the
         editor area uncluttered for cpp programs that never print. -->
    <Pane :size="50" :min-size="20" class="flex flex-col">
      <Splitpanes horizontal class="min-h-0 flex-1">
        <Pane :size="terminalVisible ? 70 : 100" :min-size="20">
          <div ref="editor-slot" class="h-full flex flex-col" />
        </Pane>
        <Pane v-if="terminalVisible" :size="30" :min-size="10">
          <slot name="terminal" />
        </Pane>
      </Splitpanes>
      <slot name="error-toast" />
    </Pane>

    <!-- Right: Visualization. The memory-map pane only mounts for byte
         producers; addressless producers (JS) give the DS view the full
         column. -->
    <Pane :size="50" :min-size="20" class="h-full" data-testid="viz-panel">
      <Splitpanes horizontal class="h-full">
        <Pane v-if="hasMemory" :size="50" :min-size="15">
          <div class="h-full overflow-hidden panel-border">
            <slot name="memory-map" />
          </div>
        </Pane>
        <Pane :size="hasMemory ? 50 : 100" :min-size="15">
          <Splitpanes class="h-full">
            <Pane :min-size="30">
              <div class="h-full overflow-hidden panel-border">
                <slot name="data-structure-view" />
              </div>
            </Pane>
            <Pane v-if="showDetail" :size="35" :min-size="15" class="overflow-auto p-2">
              <slot name="detail-panel" />
            </Pane>
          </Splitpanes>
        </Pane>
      </Splitpanes>
    </Pane>
  </Splitpanes>
</template>
