<script setup lang="ts">
import { Pane } from 'splitpanes'
import { useTemplateRef } from 'vue'
import PaneSplit from '~/components/PaneSplit.vue'

defineProps<{
  terminalVisible: boolean
  showDetail: boolean
  /** Show the byte-memory or scope/object inspector above the graph. */
  hasInspector: boolean
}>()

const editorSlot = useTemplateRef<HTMLDivElement>('editor-slot')
defineExpose({ editorSlot })
</script>

<template>
  <PaneSplit label="Editor width" class="min-h-0 flex-1">
    <Pane :size="50" :min-size="20" class="flex flex-col">
      <PaneSplit label="Editor height" horizontal class="min-h-0 flex-1">
        <Pane :size="terminalVisible ? 70 : 100" :min-size="20">
          <div ref="editor-slot" class="h-full flex flex-col" />
        </Pane>
        <Pane v-if="terminalVisible" :size="30" :min-size="10">
          <slot name="terminal" />
        </Pane>
      </PaneSplit>
      <slot name="error-toast" />
    </Pane>

    <!-- Right: capability-selected inspector above the data structure graph. -->
    <Pane :size="50" :min-size="20" class="h-full" data-testid="viz-panel">
      <PaneSplit label="Inspector height" horizontal class="h-full">
        <Pane v-if="hasInspector" :size="50" :min-size="15">
          <div class="h-full overflow-hidden panel-border">
            <slot name="memory-map" />
          </div>
        </Pane>
        <Pane :size="hasInspector ? 50 : 100" :min-size="15">
          <PaneSplit label="Graph width" class="h-full">
            <Pane :min-size="30">
              <div class="h-full overflow-hidden panel-border">
                <slot name="data-structure-view" />
              </div>
            </Pane>
            <Pane v-if="showDetail" :size="35" :min-size="15" class="overflow-auto p-2">
              <slot name="detail-panel" />
            </Pane>
          </PaneSplit>
        </Pane>
      </PaneSplit>
    </Pane>
  </PaneSplit>
</template>
