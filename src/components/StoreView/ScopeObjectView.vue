<script setup lang="ts">
import { Pane } from 'splitpanes'
import { computed, useTemplateRef } from 'vue'
import PaneSplit from '~/components/PaneSplit.vue'
import { useObjectInspection } from '~/composables/useObjectInspection'
import { useStatementHighlights } from '~/composables/useStatementHighlights'
import { useActiveAdapter } from '~/language-support/injection'
import { scopeEntries } from '~/visualization/values'
import ObjectCard from './ObjectCard.vue'
import ReferenceOverlay from './ReferenceOverlay.vue'
import StoreStatus from './StoreStatus.vue'
import { valueText } from './valueText'

const adapter = useActiveAdapter()
const inspection = useObjectInspection()!
const surface = useTemplateRef('surface')
const overlay = useTemplateRef('overlay')
const scopes = computed(() => adapter.value.values?.scopes?.() ?? [])
const scopeRoles = computed(() => {
  const stack = adapter.value.values?.scopeStack?.()
  const roles = new Map<string, string>()
  if (stack) {
    roles.set(stack.global.key, 'global')
    for (const frame of stack.frames) {
      for (const scope of frame.scopes)
        roles.set(scope.key, !stack.activeFrameKey ? '' : frame.key === stack.activeFrameKey ? 'outer' : 'caller')
    }
    if (stack.activeScopeKey)
      roles.set(stack.activeScopeKey, 'current')
  }
  return roles
})
const objects = computed(() => adapter.value.values?.roots().filter(node => node.scope === 'heap') ?? [])
const count = computed(() => scopes.value.reduce((sum, scope) => sum + scope.bindings.length, 0))
const { accessAttributes } = useStatementHighlights()
</script>

<template>
  <section class="h-full min-h-0 flex flex-col" data-testid="scope-object-view" @keydown.esc="inspection.clear()">
    <div ref="surface" class="relative min-h-0 flex-1 p-2">
      <PaneSplit label="Scopes width" class="h-full" @resize="overlay?.measure()">
        <Pane :size="43" :min-size="20">
          <section class="h-full min-h-0 flex flex-col overflow-hidden border border-gray-200 rounded-lg dark:border-gray-800" aria-label="Scopes">
            <header class="store-column-heading">
              <strong>Scopes</strong><span class="bg-blue-100 text-blue-800 dark:bg-blue-900/60 dark:text-blue-300">{{ count }} {{ count === 1 ? 'binding' : 'bindings' }}</span>
            </header>
            <div data-store-scroll class="min-h-0 flex-1 overflow-auto overscroll-none p-1.5">
              <section v-for="scope in scopes" :key="scope.key" class="mb-1.5 overflow-hidden border border-l-3 border-gray-200 rounded-md bg-white shadow-sm dark:border-gray-700 dark:bg-gray-900" :data-testid="`scope-${scope.key}`">
                <header class="flex items-center justify-between gap-2 bg-gray-100 px-2 py-1 text-[10px] font-mono dark:bg-gray-800/80">
                  <strong class="break-anywhere text-[11px] text-blue-800 font-medium dark:text-blue-300">{{ scope.label }}</strong>
                  <span class="text-slate-600 dark:text-slate-300">{{ scopeRoles.get(scope.key) ?? scope.kind }}</span>
                </header>
                <button
                  v-for="node in scopeEntries(scope)" :key="node.loc.key" type="button" class="store-binding" :data-testid="`binding-${node.loc.key}`" :aria-label="`${scope.label}: ${node.label} = ${node.display}`"
                  :data-return-value="node === scope.returnValue || undefined"
                  :data-shared-reference="inspection.sharesTarget(node) || undefined"
                  v-bind="accessAttributes(node)" :aria-pressed="inspection.pinned.value?.key === node.loc.key"
                  :class="{ 'bg-purple-500/10!': inspection.activeLoc.value?.key === node.loc.key }"
                  @pointerenter="inspection.inspect(node.loc)" @pointerleave="inspection.inspect(null)" @focus="inspection.inspect(node.loc)" @blur="inspection.inspect(null)" @click="inspection.pin(node.loc)"
                >
                  <span class="text-slate-600 dark:text-slate-300">{{ node.label }}</span><span :data-store-source="node.loc.key" :class="valueText(node)">{{ node.display }}<span v-if="inspection.pinned.value?.key === node.loc.key" aria-hidden="true" class="ml-1 text-purple-700 dark:text-purple-300">●</span></span>
                </button>
                <p v-if="!scope.bindings.length && !scope.returnValue" class="p-2 text-[10px] text-gray-400 italic">
                  No initialized bindings
                </p>
              </section>
            </div>
          </section>
        </Pane>
        <Pane :size="57" :min-size="20">
          <section class="h-full min-h-0 flex flex-col overflow-hidden border border-gray-200 rounded-lg dark:border-gray-800" aria-label="Objects">
            <header class="store-column-heading">
              <strong>Objects</strong><span class="bg-green-100 text-green-800 dark:bg-green-900/60 dark:text-green-300">{{ objects.length }} {{ objects.length === 1 ? 'object' : 'objects' }}</span>
            </header>
            <div data-store-scroll class="min-h-0 flex flex-1 flex-col gap-1.5 overflow-auto overscroll-none p-1.5">
              <ObjectCard v-for="node in objects" :key="node.loc.key" :node="node" />
              <p v-if="!objects.length" class="p-4 text-center text-xs text-gray-400 italic">
                No live objects
              </p>
            </div>
          </section>
        </Pane>
      </PaneSplit>
      <ReferenceOverlay ref="overlay" :surface="surface" />
    </div>
    <StoreStatus />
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
  color: #475569;
}
.dark .store-column-heading strong {
  color: #cbd5e1;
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
  overflow-wrap: anywhere;
}
@media (pointer: coarse) {
  .store-binding {
    min-block-size: 44px;
  }
}
.store-binding:last-child {
  border-bottom: 0;
}
.store-binding:focus-visible {
  outline: 2px solid #60a5fa;
  outline-offset: -2px;
}
</style>
