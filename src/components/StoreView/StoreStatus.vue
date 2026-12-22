<script setup lang="ts">
import type { EffectTarget } from '~/language-support/contract/effects'
import { computed } from 'vue'
import { useObjectInspection } from '~/composables/useObjectInspection'
import { useStatementHighlights } from '~/composables/useStatementHighlights'
import { useActiveAdapter } from '~/language-support/injection'

const adapter = useActiveAdapter()
const inspection = useObjectInspection()!
const { statement } = useStatementHighlights()

function labels(targets: readonly EffectTarget[]) {
  const names = new Set<string>()
  for (const target of targets) {
    if (target.kind !== 'value')
      continue
    const root = adapter.value.values?.at(target.loc)
    let name = root?.varName ?? target.loc.key
    for (const key of target.path ?? [])
      name += typeof key === 'number' ? `[${key}]` : /^[$\w]+$/.test(key) ? `.${key}` : `[${JSON.stringify(key)}]`
    names.add(name)
  }
  return [...names].join(', ')
}

const reads = computed(() => labels(statement.value.reads))
const writes = computed(() => labels(statement.value.writes))
const selected = computed(() => {
  const node = inspection.active.value
  if (!node)
    return ''
  const target = inspection.target.value
  if (!target)
    return `${node.label} = ${node.display}`
  const values = adapter.value.values
  const refs = values?.referrersOf(target.loc) ?? []
  const names = refs.filter(ref => ref.loc.key !== node.loc.key && ref.varName).map((ref) => {
    const owner = inspection.owner(ref)
    return owner ? `${ref.label} (${owner})` : ref.label
  })
  const label = node === target ? target.loc.key : `${node.label} → ${target.loc.key}`
  return names.length ? `${label} ← ${names.join(', ')}` : label
})
</script>

<template>
  <div class="store-status">
    <div class="status-content" role="status">
      <span v-if="selected" class="selected">{{ selected }}</span>
      <template v-else>
        <span v-if="reads"><b class="operand-read">Read</b> {{ reads }}</span>
        <span v-if="writes"><b class="operand-write">Write</b> {{ writes }}</span>
      </template>
    </div>
    <button v-if="inspection.pinned.value" type="button" @click="inspection.clear()">
      Clear pin ×
    </button>
  </div>
</template>

<style scoped>
.store-status {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.25rem 0.75rem;
  border-block-start: 1px solid #9ca3af40;
  color: #475569;
  font: 0.75rem/1.6 monospace;
}
.status-content {
  flex: 1;
  display: flex;
  flex-wrap: wrap;
  column-gap: 1.25rem;
  min-block-size: 1.5rem;
  max-block-size: 4.75rem;
  overflow: auto;
  align-items: center;
  overflow-wrap: anywhere;
}
.status-content b {
  font: 600 0.75rem/1.3 sans-serif;
}
.operand-read {
  color: var(--access-read);
}
.operand-write {
  color: var(--access-write);
}
.selected,
button {
  color: #7040b4;
}
button {
  min-block-size: 24px;
  white-space: nowrap;
}
.dark .store-status {
  color: #cbd5e1;
}
.dark .selected,
.dark button {
  color: #c4b5fd;
}
@media (pointer: coarse) {
  .status-content,
  button {
    min-block-size: 44px;
  }
}
</style>
