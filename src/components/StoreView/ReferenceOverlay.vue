<script setup lang="ts">
import { useEventListener, useResizeObserver } from '@vueuse/core'
import { nextTick, shallowRef, useId, watch } from 'vue'
import { useObjectInspection } from '~/composables/useObjectInspection'
import { useActiveAdapter } from '~/language-support/injection'

const props = defineProps<{ surface: HTMLElement | null }>()
const inspection = useObjectInspection()!
const adapter = useActiveAdapter()
const path = shallowRef('')
const id = useId()
function find(attribute: string, key: string): HTMLElement | undefined {
  return Array.from(props.surface?.querySelectorAll<HTMLElement>(`[${attribute}]`) ?? []).find(el => el.getAttribute(attribute) === key)
}
function measure() {
  const active = inspection.active.value
  const targetKey = active?.pointer?.isNull ? undefined : active?.pointer?.targetRoot?.loc.key
  const source = active && find('data-store-source', active.loc.key)
  const target = targetKey && find('data-store-target', targetKey)
  if (!source || !target || !props.surface) {
    path.value = ''
    return
  }
  const visible = (element: HTMLElement) => {
    const clip = element.closest('[data-store-scroll]')?.getBoundingClientRect()
    const rect = element.getBoundingClientRect()
    return !clip || (rect.bottom > clip.top && rect.top < clip.bottom)
  }
  if (!visible(source) || !visible(target)) {
    path.value = ''
    return
  }
  const r = props.surface.getBoundingClientRect()
  const a = source.getBoundingClientRect()
  const b = target.getBoundingClientRect()
  const x1 = a.right - r.left
  const y1 = a.top + a.height / 2 - r.top
  const x2 = b.left - r.left
  const y2 = b.top + Math.min(18, b.height / 2) - r.top
  if (x1 < x2) {
    const bend = Math.max(20, (x2 - x1) / 2)
    path.value = `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2 - 3} ${y2}`
  }
  else {
    const right = props.surface.clientWidth - 3
    path.value = `M ${x1} ${y1} C ${right} ${y1}, ${right} ${y2}, ${b.right - r.left + 3} ${y2}`
  }
}
watch(() => [inspection.active.value, adapter.value.version.value, props.surface], async () => {
  await nextTick()
  const active = inspection.active.value
  const target = active?.pointer?.targetRoot
  if (target && active?.root.scope !== 'heap')
    find('data-store-target', target.loc.key)?.scrollIntoView?.({ block: 'nearest' })
  measure()
}, { immediate: true })
useResizeObserver(() => props.surface, measure)
useEventListener(() => props.surface, 'scroll', measure, { capture: true })
// Splitpanes emits resize while dragging; expose a post-layout measurement hook.
defineExpose({ measure })
</script>

<template>
  <svg class="pointer-events-none absolute inset-0 z-10 h-full w-full overflow-hidden" aria-label="Inspected reference arrow" data-testid="store-reference-overlay">
    <defs><linearGradient :id="`${id}-gradient`"><stop offset="0" stop-color="#a78bfa" /><stop offset="1" stop-color="#fb923c" /></linearGradient><marker :id="`${id}-head`" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0,0 L8,4 L0,8" fill="#fb923c" /></marker></defs>
    <path v-if="path" :d="path" fill="none" :stroke="`url(#${id}-gradient)`" stroke-width="2" :marker-end="`url(#${id}-head)`" />
  </svg>
</template>
