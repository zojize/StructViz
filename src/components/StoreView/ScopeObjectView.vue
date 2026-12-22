<script setup lang="ts">
import type { ValueNode } from '~/language-support/contract/values'
import { Pane, Splitpanes } from 'splitpanes'
import { computed, useTemplateRef } from 'vue'
import { useObjectInspection } from '~/composables/useObjectInspection'
import { useActiveAdapter } from '~/language-support/injection'
import { effectMatches } from '~/visualization/effects'
import ObjectCard from './ObjectCard.vue'
import ReferenceOverlay from './ReferenceOverlay.vue'

const adapter = useActiveAdapter()
const inspection = useObjectInspection()!
const surface = useTemplateRef('surface')
const overlay = useTemplateRef('overlay')
const scopes = computed(() => adapter.value.values?.scopes?.() ?? [])
const objects = computed(() => adapter.value.values?.roots().filter(node => node.scope === 'heap') ?? [])
const count = computed(() => scopes.value.reduce((sum, scope) => sum + scope.bindings.length, 0))
const target = computed(() => inspection.active.value?.pointer?.targetRoot)
function changed(node: ValueNode) {
  return effectMatches(adapter.value.lastStep.value.writes, node.loc, adapter.value.values)
}
</script>

<template>
  <section class="h-full min-h-0 flex flex-col" data-testid="scope-object-view" @keydown.esc="inspection.clear()">
    <div ref="surface" class="relative min-h-0 flex-1 p-2">
      <Splitpanes class="h-full" @resize="overlay?.measure()">
        <Pane :size="43" :min-size="20">
          <section class="h-full min-h-0 flex flex-col overflow-hidden border border-gray-200 rounded-lg dark:border-gray-800" aria-label="Scopes">
            <header class="store-column-heading">
              <strong>Scopes</strong><span class="bg-blue-100 text-blue-700 dark:bg-blue-900/60 dark:text-blue-300">{{ count }} bindings</span>
            </header>
            <div data-store-scroll class="min-h-0 flex-1 overflow-auto overscroll-none p-1.5">
              <section v-for="scope in scopes" :key="scope.key" class="mb-1.5 overflow-hidden border border-l-3 border-gray-200 rounded-md bg-white shadow-sm dark:border-gray-700 dark:bg-gray-900" :data-testid="`scope-${scope.key}`">
                <header class="flex items-center justify-between gap-2 bg-gray-100 px-2 py-1 text-[10px] font-mono dark:bg-gray-800/80">
                  <strong class="text-blue-600/80 font-medium dark:text-blue-300/80">{{ scope.label }}</strong><span class="text-[9px] text-gray-400">{{ scope.kind === 'local' ? 'current' : scope.kind === 'caller' ? 'caller' : 'global' }}</span>
                </header>
                <button
                  v-for="node in scope.bindings" :key="node.loc.key" class="store-binding" :data-testid="`binding-${node.loc.key}`" :aria-label="`${scope.label}: ${node.label} = ${node.display}`"
                  :class="{ 'bg-purple-500/10!': inspection.activeLoc.value?.key === node.loc.key, 'bg-yellow-500/10': changed(node) }"
                  @pointerenter="inspection.inspect(node.loc)" @pointerleave="inspection.inspect(null)" @focus="inspection.inspect(node.loc)" @blur="inspection.inspect(null)" @click="inspection.pin(node.loc)"
                >
                  <span class="text-gray-500">{{ node.label }}</span><span :data-store-source="node.loc.key" :class="node.pointer ? (node.pointer.isNull ? 'text-red-400' : 'text-green-600 dark:text-green-400') : node.kind === 'string' ? 'text-teal-600 dark:text-teal-300' : 'text-orange-600 dark:text-orange-300'">{{ node.display }}<span v-if="inspection.pinned.value?.key === node.loc.key" class="ml-1 text-purple-400">●</span></span>
                </button>
                <p v-if="!scope.bindings.length" class="p-2 text-[10px] text-gray-400 italic">
                  No initialized bindings
                </p>
              </section>
            </div>
          </section>
        </Pane>
        <Pane :size="57" :min-size="20">
          <section class="h-full min-h-0 flex flex-col overflow-hidden border border-gray-200 rounded-lg dark:border-gray-800" aria-label="Objects">
            <header class="store-column-heading">
              <strong>Objects</strong><span class="bg-green-100 text-green-700 dark:bg-green-900/60 dark:text-green-300">{{ objects.length }} objects</span>
            </header>
            <div data-store-scroll class="min-h-0 flex flex-1 flex-col gap-1.5 overflow-auto overscroll-none p-1.5">
              <ObjectCard v-for="node in objects" :key="node.loc.key" :node="node" />
              <p v-if="!objects.length" class="p-4 text-center text-xs text-gray-400 italic">
                No live objects
              </p>
            </div>
          </section>
        </Pane>
      </Splitpanes>
      <ReferenceOverlay ref="overlay" :surface="surface" />
    </div>
    <div class="min-h-7 flex items-center justify-between gap-2 border-t border-gray-200 px-2 py-1 text-[10px] text-gray-500 font-mono dark:border-gray-800" role="status">
      <span v-if="inspection.active.value"><span class="text-purple-400">{{ inspection.active.value.label }}</span> {{ target ? `→ ${target.loc.key}` : `= ${inspection.active.value.display || inspection.active.value.loc.key}` }}</span><span v-else>Hover to trace · click to pin</span>
      <button v-if="inspection.pinned.value" class="cursor-pointer rounded bg-gray-500/10 px-1.5 py-0.5" @click="inspection.clear()">
        Clear pin ×
      </button>
    </div>
  </section>
</template>

<style scoped>
.store-column-heading {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border-bottom: 1px solid #9ca3af30;
  background: #9ca3af08;
  font-size: 10px;
}
.store-column-heading strong {
  text-transform: uppercase;
  letter-spacing: 0.5px;
  color: #9ca3af;
}
.store-column-heading span {
  padding: 2px 6px;
  border-radius: 4px;
}
.store-binding {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 12px;
  cursor: pointer;
  width: 100%;
  text-align: left;
  padding: 7px 8px;
  border-bottom: 1px solid #9ca3af25;
  font: 12px monospace;
}
.store-binding:last-child {
  border-bottom: 0;
}
.store-binding:focus-visible {
  outline: 2px solid #60a5fa;
  outline-offset: -2px;
}
</style>
