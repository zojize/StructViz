<script setup lang="ts">
import { useId, useTemplateRef } from 'vue'
import { navigateTabs } from '~/components/tabNavigation'

defineProps<{
  terminalVisible?: boolean
  showDetail: boolean
  /** Show the byte-memory or scope/object inspector above the graph. */
  hasInspector: boolean
}>()

const mobileTab = defineModel<'code' | 'viz'>('mobileTab', { required: true })
const id = useId()
const tabs = [
  { value: 'code', label: 'Code', icon: 'i-carbon-code' },
  { value: 'viz', label: 'Visualize', icon: 'i-carbon-data-vis-1' },
] as const

const editorSlot = useTemplateRef<HTMLDivElement>('editor-slot')
defineExpose({ editorSlot })
</script>

<template>
  <div
    role="tablist" aria-label="Program view"
    class="flex border-b border-gray-200 dark:border-gray-800"
    @keydown="navigateTabs"
  >
    <button
      v-for="tab in tabs" :id="`${id}-${tab.value}`" :key="tab.value"
      type="button" role="tab"
      :aria-selected="mobileTab === tab.value"
      :aria-controls="`${id}-${tab.value}-panel`"
      :tabindex="mobileTab === tab.value ? 0 : -1"
      class="flex-1 py-1.5 text-center text-xs font-medium transition-colors"
      :class="mobileTab === tab.value
        ? 'text-vitesse border-b-2 border-vitesse'
        : 'text-gray-500 dark:text-gray-400'"
      @click="mobileTab = tab.value"
    >
      <div class="mr-1 inline-block align-middle text-[0.85em]" :class="tab.icon" />
      {{ tab.label }}
    </button>
  </div>

  <!-- Tabbed content -->
  <div class="min-h-0 flex flex-1 flex-col overflow-hidden" :class="terminalVisible && 'landscape:flex-row'">
    <!-- Code tab -->
    <div
      v-show="mobileTab === 'code'" :id="`${id}-code-panel`"
      role="tabpanel" :aria-labelledby="`${id}-code`"
      class="min-h-0 min-w-0 flex flex-1 flex-col"
    >
      <slot name="error-toast" />
      <div ref="editor-slot" class="min-h-0 flex flex-1 flex-col" />
    </div>

    <!-- Viz tab -->
    <div
      v-show="mobileTab === 'viz'" :id="`${id}-viz-panel`"
      role="tabpanel" :aria-labelledby="`${id}-viz`"
      class="min-h-0 flex flex-1 flex-col overflow-hidden" data-testid="mobile-viz-panel"
    >
      <div v-if="hasInspector" class="h-1/2 overflow-hidden panel-border">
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

    <div v-if="terminalVisible" class="[overflow-wrap:anywhere] max-h-full shrink-0 basis-[clamp(6rem,30%,14rem)] overflow-hidden">
      <slot name="terminal" />
    </div>
  </div>
</template>
