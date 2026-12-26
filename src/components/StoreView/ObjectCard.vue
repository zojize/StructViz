<script setup lang="ts">
import type { ValueNode } from '~/language-support/contract/values'
import { computed } from 'vue'
import { useObjectInspection } from '~/composables/useObjectInspection'
import ValueFields from './ValueFields.vue'

const props = defineProps<{ node: ValueNode, suppressClick?: boolean, fieldLimit?: number }>()
const inspection = useObjectInspection()
const title = computed(() => props.node.kind === 'array' ? props.node.label : props.node.typeLabel)
</script>

<template>
  <article
    :data-store-target="node.loc.key" :data-testid="`object-card-${node.loc.key}`"
    class="border border-l-3 border-gray-200 rounded-md bg-white p-2 text-xs shadow-sm dark:border-gray-700 dark:bg-gray-900"
    :class="{ 'bg-orange-500/10! ring-1 ring-orange-400/60': inspection?.active.value?.pointer?.targetRoot?.loc.key === node.loc.key || inspection?.activeLoc.value?.key === node.loc.key, 'bg-purple-500/10! ring-1 ring-purple-400/60': inspection?.active.value?.root.loc.key === node.loc.key && inspection?.activeLoc.value?.key !== node.loc.key }"
  >
    <header class="mb-1 flex items-baseline justify-between gap-2">
      <button type="button" class="min-w-0 flex flex-1 flex-wrap cursor-pointer items-baseline gap-2 text-left" :aria-label="`Inspect ${title} ${node.loc.key}`" :aria-pressed="inspection?.pinned.value?.key === node.loc.key" @pointerenter="inspection?.inspect(node.loc)" @pointerleave="inspection?.inspect(null)" @focus="inspection?.inspect(node.loc)" @blur="inspection?.inspect(null)" @click="!suppressClick && inspection?.pin(node.loc)">
        <strong class="break-anywhere text-sm" :class="node.displayHint?.container === 'mapping' ? 'text-amber-800 dark:text-amber-300' : 'text-cyan-800 dark:text-cyan-300'">{{ title }}</strong>
        <span class="text-xs text-slate-600 font-mono dark:text-slate-300">{{ node.loc.key }}</span>
      </button>
      <small v-if="node.kind !== 'array'" class="text-[11px] text-slate-600 dark:text-slate-300">{{ node.displayHint?.container === 'instance' ? 'instance' : `${node.arity} ${node.arity === 1 ? 'entry' : 'entries'}` }}</small>
    </header>
    <ValueFields :node="node" :suppress-click="suppressClick" :limit="fieldLimit" />
  </article>
</template>

<style scoped>
header > button {
  min-block-size: 24px;
  overflow-wrap: anywhere;
}
@media (pointer: coarse) {
  header > button {
    min-block-size: 44px;
  }
}
</style>
