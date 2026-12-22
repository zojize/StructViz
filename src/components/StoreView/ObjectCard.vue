<script setup lang="ts">
import type { ValueNode } from '~/language-support/contract/values'
import { useObjectInspection } from '~/composables/useObjectInspection'
import ValueFields from './ValueFields.vue'

defineProps<{ node: ValueNode, suppressClick?: boolean }>()
const inspection = useObjectInspection()
</script>

<template>
  <article
    :data-store-target="node.loc.key" :data-testid="`object-card-${node.loc.key}`"
    class="border border-l-3 border-gray-200 rounded-md bg-white p-2 text-xs shadow-sm dark:border-gray-700 dark:bg-gray-900"
    :class="{ 'bg-orange-500/10! ring-1 ring-orange-400/60': inspection?.active.value?.pointer?.targetRoot?.loc.key === node.loc.key || inspection?.activeLoc.value?.key === node.loc.key, 'bg-purple-500/10! ring-1 ring-purple-400/60': inspection?.active.value?.root.loc.key === node.loc.key && inspection?.activeLoc.value?.key !== node.loc.key }"
  >
    <button class="mb-1 w-full flex cursor-pointer items-baseline justify-between gap-2 text-left" :aria-label="`Inspect ${node.typeLabel} ${node.loc.key}`" @pointerenter="inspection?.inspect(node.loc)" @pointerleave="inspection?.inspect(null)" @focus="inspection?.inspect(node.loc)" @blur="inspection?.inspect(null)" @click="!suppressClick && inspection?.pin(node.loc)">
      <span><strong class="text-sm" :class="node.displayHint?.container === 'mapping' ? 'text-amber-600 dark:text-amber-400' : 'text-accent-cyan'">{{ node.typeLabel }}</strong><small class="ml-2 text-[9px] text-gray-400">{{ node.displayHint?.container === 'instance' ? 'instance' : `${node.arity} ${node.kind === 'array' ? 'items' : 'entries'}` }}</small></span>
      <span class="text-[10px] text-gray-500 font-mono">{{ node.loc.key }}</span>
    </button>
    <ValueFields :node="node" :suppress-click="suppressClick" />
  </article>
</template>
