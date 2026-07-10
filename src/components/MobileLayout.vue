<script setup lang="ts">
import { useTemplateRef } from 'vue'

defineProps<{
  showDetail: boolean
  /** Whether the active producer has a byte view. When false (the JS
   *  object-graph producer), the memory-map area isn't mounted — the DS view
   *  takes the viz tab's full height. */
  hasMemory: boolean
}>()

const mobileTab = defineModel<'code' | 'viz'>('mobileTab', { required: true })

const editorSlot = useTemplateRef<HTMLDivElement>('editor-slot')
defineExpose({ editorSlot })
</script>

<template>
  <!-- Tab toggle -->
  <div class="flex border-b border-gray-200 dark:border-gray-800">
    <button
      class="flex-1 py-1.5 text-center text-xs font-medium transition-colors"
      :class="mobileTab === 'code'
        ? 'text-vitesse border-b-2 border-vitesse'
        : 'text-gray-500 dark:text-gray-400'"
      @click="mobileTab = 'code'"
    >
      <div class="i-carbon-code mr-1 inline-block align-middle text-[0.85em]" />
      Code
    </button>
    <button
      class="flex-1 py-1.5 text-center text-xs font-medium transition-colors"
      :class="mobileTab === 'viz'
        ? 'text-vitesse border-b-2 border-vitesse'
        : 'text-gray-500 dark:text-gray-400'"
      @click="mobileTab = 'viz'"
    >
      <div class="i-carbon-data-vis-1 mr-1 inline-block align-middle text-[0.85em]" />
      Visualize
    </button>
  </div>

  <!-- Tabbed content -->
  <div class="min-h-0 flex flex-1 flex-col overflow-hidden">
    <!-- Code tab -->
    <div v-show="mobileTab === 'code'" class="min-h-0 flex flex-1 flex-col">
      <slot name="error-toast" />
      <div ref="editor-slot" class="min-h-0 flex flex-1 flex-col" />
    </div>

    <!-- Viz tab -->
    <div v-show="mobileTab === 'viz'" class="min-h-0 flex flex-1 flex-col overflow-hidden" data-testid="mobile-viz-panel">
      <div v-if="hasMemory" class="h-1/2 overflow-hidden panel-border">
        <slot name="memory-map" />
      </div>
      <div class="min-h-0 flex-1 overflow-hidden panel-border">
        <slot name="data-structure-view" />
      </div>
      <Transition
        enter-active-class="transition-all duration-200 ease-out"
        enter-from-class="translate-y-full"
        leave-active-class="transition-all duration-150 ease-in"
        leave-to-class="translate-y-full"
      >
        <div v-if="showDetail" class="max-h-1/3 overflow-auto border-t border-gray-200 bg-white p-2 dark:border-gray-800 dark:bg-gray-900">
          <slot name="detail-panel" />
        </div>
      </Transition>
    </div>
  </div>
</template>
