<script setup lang="ts">
import type { ScopeFrameLayout, ScopeSize, ScopeToken } from './model'
import type { Loc, ValueNode } from '~/language-support/contract/values'
import { useEventListener, useMediaQuery, useResizeObserver, useSessionStorage } from '@vueuse/core'
import { computed, nextTick, reactive, shallowRef, useTemplateRef, watch } from 'vue'
import CanvasArrow from '~/components/CanvasArrow.vue'
import StoreStatus from '~/components/StoreView/StoreStatus.vue'
import { useObjectInspection } from '~/composables/useObjectInspection'
import { useActiveAdapter } from '~/language-support/injection'
import { buildScopeFrames, constrainScopePosition, layoutScopeFrames } from './model'
import { referenceLane } from './referenceLane'
import ScopeToolbar from './ScopeToolbar.vue'
import ScopeValue from './ScopeValue.vue'
import { useScopeCamera } from './useScopeCamera'

const adapter = useActiveAdapter()
const inspection = useObjectInspection()!
const viewport = useTemplateRef<HTMLElement>('viewport')
const content = useTemplateRef<HTMLElement>('content')
const sizes = reactive(new Map<string, ScopeSize>())
const positions = reactive(new Map<string, { x: number, y: number }>())
const hoverFrame = shallowRef<string | null>(null)
const pinnedFrame = shallowRef<string | null>(null)
const viewSize = shallowRef<ScopeSize>()
const overview = useSessionStorage('scope-overview', false)
const compact = computed(() => (viewSize.value?.width ?? Infinity) < 540)
const arrangingKey = shallowRef<string | null>(null)
const moveAnnouncement = shallowRef('')
const frames = computed(() => {
  const values = adapter.value.values
  const stack = values?.scopeStack?.()
  if (!stack?.activeFrameKey && !adapter.value.recentEvents.value.length && !values?.roots().length)
    return []
  return values && stack ? buildScopeFrames(stack, values) : []
})
const layout = computed(() => layoutScopeFrames(frames.value, sizes, compact.value, overview.value ? viewSize.value : undefined))
const status = computed(() => {
  const current = adapter.value
  if (current.state.error)
    return 'Execution stopped'
  return current.state.halted && current.recentEvents.value.length ? 'Program finished' : ''
})
const tokenIndex = computed(() => new Map(layout.value.frames.flatMap(frame => frame.tokens.map(token => [token.key, { frame, token }] as const))))
const arranging = computed(() => arrangingKey.value ? tokenIndex.value.get(arrangingKey.value)?.token : undefined)
const {
  panOffset,
  zoom,
  didDrag,
  getDragDelta,
  getActiveDragKey,
  cancelDrag,
  activeFrame,
  focusedFrame,
  visibleFrames,
  show,
  zoomBy,
  pan,
} = useScopeCamera(viewport, layout, overview, moveToken)
const coarse = useMediaQuery('(pointer: coarse)')
// Tiny cards are a preview. Open the entire frame as one target and restore
// the individual controls at a scale where they can be manipulated.
const miniature = computed(() => overview.value && zoom.value < (coarse.value ? 1 : 0.5))
watch(miniature, (small) => {
  if (small) {
    arrangingKey.value = null
    onLeave()
  }
})
function inspectCall(key: string) {
  show(false, key)
  viewport.value?.focus({ preventScroll: true })
}
function moveToken(key: string, dx: number, dy: number) {
  const item = tokenIndex.value.get(key)
  if (!item)
    return
  const { frame, token } = item
  const layer = frame.layers.find(layer => layer.key === token.layerKey)!
  const saved = constrainScopePosition(positions.get(key) ?? token, token, layer.rect, layer.innerRect)
  const next = constrainScopePosition({ x: saved.x + dx, y: saved.y + dy }, token, layer.rect, layer.innerRect)
  positions.set(key, next)
  const direction = Math.abs(dx) >= Math.abs(dy) ? (dx < 0 ? 'left' : 'right') : (dy < 0 ? 'up' : 'down')
  moveAnnouncement.value = ''
  void nextTick(() => {
    moveAnnouncement.value = next.x === saved.x && next.y === saved.y ? `${token.node.label} is at its scope boundary.` : `Moved ${token.node.label} ${direction}.`
  })
}
function position(frame: ScopeFrameLayout, token: ScopeToken) {
  const layer = frame.layers.find(layer => layer.key === token.layerKey)!
  const saved = constrainScopePosition(positions.get(token.key) ?? token, token, layer.rect, layer.innerRect)
  const delta = getDragDelta(token.key)
  return constrainScopePosition({ x: saved.x + delta.x, y: saved.y + delta.y }, token, layer.rect, layer.innerRect)
}
function measure(key: string, size: ScopeSize) {
  const old = sizes.get(key)
  if (size.width > 0 && size.height > 0 && (old?.width !== size.width || old.height !== size.height))
    sizes.set(key, size)
}
function resetLayout() {
  positions.clear()
  show(overview.value)
}
function onContext(frame: ScopeFrameLayout, node?: ValueNode) {
  hoverFrame.value = frame.key
  if (node)
    inspection.inspect(node.loc)
}
function onLeave() {
  if (!getActiveDragKey()) {
    hoverFrame.value = null
    inspection.inspect(null)
  }
}
watch(inspection.pinned, (loc) => {
  pinnedFrame.value = loc ? hoverFrame.value ?? activeFrame.value?.key ?? null : null
})
watch([overview, () => focusedFrame.value?.key], () => {
  if (hoverFrame.value && !visibleFrames.value.some(frame => frame.key === hoverFrame.value))
    onLeave()
  if (arrangingKey.value && !visibleFrames.value.some(frame => frame.tokens.some(token => token.key === arrangingKey.value)))
    arrangingKey.value = null
})
function clearViewState() {
  positions.clear()
  sizes.clear()
  hoverFrame.value = null
  pinnedFrame.value = null
  arrangingKey.value = null
  cancelDrag()
}
watch(() => adapter.value, clearViewState)
watch(() => adapter.value.version.value, () => {
  const keys = tokenIndex.value
  for (const key of positions.keys()) {
    if (!keys.has(key))
      positions.delete(key)
  }
  const live = new Set([...keys.values()].map(item => item.token.node.loc.key))
  for (const key of sizes.keys()) {
    if (!live.has(key))
      sizes.delete(key)
  }
  if (!keys.size)
    clearViewState()
})
useResizeObserver(viewport, ([entry]) => {
  const { width, height } = entry.contentRect
  if (width > 0 && height > 0)
    viewSize.value = { width, height }
  scheduleArrows()
})
useEventListener(window, 'keydown', (event) => {
  if (event.key === 'Escape') {
    inspection.clear()
    arrangingKey.value = null
  }
})

interface ReferenceArrow {
  id: string
  frameKey: string
  fieldLoc: Loc
  fromPos: { x: number, y: number }
  fromSize: { w: number, h: number }
  toPos: { x: number, y: number }
  toSize: { w: number, h: number }
  fromFieldY?: number
  laneX?: number
  isSelf: boolean
}
const arrows = shallowRef<ReferenceArrow[]>([])
function visible(element: HTMLElement) {
  const clip = element.closest<HTMLElement>('[data-scope-scroll]')?.getBoundingClientRect()
  const rect = element.getBoundingClientRect()
  return !clip || (rect.top >= clip.top && rect.bottom <= clip.bottom + 1)
}
function sceneRect(element: HTMLElement) {
  const surface = viewport.value!
  const origin = surface.getBoundingClientRect()
  const rect = element.getBoundingClientRect()
  return { x: (rect.left - origin.left - panOffset.x + surface.scrollLeft) / zoom.value, y: (rect.top - origin.top - panOffset.y + surface.scrollTop) / zoom.value, w: rect.width / zoom.value, h: rect.height / zoom.value }
}
function measureArrows() {
  const selected = inspection.active.value
  if (!selected || !viewport.value || !content.value) {
    arrows.value = []
    return
  }
  const owns = (frame: ScopeFrameLayout) => frame.tokens.some(token => token.node.loc.key === selected.root.loc.key)
  const preferred = hoverFrame.value ?? pinnedFrame.value
  const frame = visibleFrames.value.find(frame => frame.key === preferred && owns(frame))
    ?? visibleFrames.value.find(frame => frame.active && owns(frame))
    ?? visibleFrames.value.find(owns)
  if (!frame) {
    arrows.value = []
    return
  }
  const references = selected.pointer
    ? (selected.pointer.isNull ? [] : [selected])
    : selected.scope === 'heap' ? adapter.value.values?.referrersOf(selected.loc) ?? [] : []
  if (!references.length) {
    arrows.value = []
    return
  }
  const result: ReferenceArrow[] = []
  const elements = new Map<string, HTMLElement>()
  for (const token of content.value.querySelectorAll<HTMLElement>('[data-token-key]')) {
    if (token.closest<HTMLElement>('[data-frame-key]')?.dataset.frameKey === frame.key)
      elements.set(token.dataset.locKey!, token)
  }
  const boxes = new Map<string, ReturnType<typeof sceneRect>>()
  for (const [key, element] of elements)
    boxes.set(key, sceneRect(element.querySelector<HTMLElement>('[data-scope-scroll], .binding-value') ?? element))
  const obstacles = [...boxes.values()]
  for (const reference of references) {
    const target = reference.pointer?.targetRoot
    if (!target)
      continue
    const sourceElement = elements.get(reference.root.loc.key)
    const targetElement = elements.get(target.loc.key)
    if (!sourceElement || !targetElement)
      continue
    const field = reference.loc.key === reference.root.loc.key
      ? undefined
      : Array.from(sourceElement.querySelectorAll<HTMLElement>('[data-field-addr]')).find(element => element.dataset.fieldAddr === reference.loc.key)
    if (field && !visible(field))
      continue
    const from = boxes.get(reference.root.loc.key)!
    const to = boxes.get(target.loc.key)!
    const fieldRect = field ? sceneRect(field) : undefined
    result.push({
      id: reference.loc.key,
      frameKey: frame.key,
      fieldLoc: reference.loc,
      fromPos: from,
      fromSize: from,
      toPos: to,
      toSize: to,
      fromFieldY: fieldRect ? fieldRect.y + fieldRect.h / 2 : undefined,
      laneX: field ? undefined : referenceLane(from, to, obstacles),
      isSelf: sourceElement === targetElement,
    })
  }
  arrows.value = result
}
function inspectArrow(loc: Loc | null, frameKey: string) {
  hoverFrame.value = loc ? frameKey : null
  inspection.inspect(loc)
}
let arrowScheduled = false
function scheduleArrows() {
  if (arrowScheduled)
    return
  arrowScheduled = true
  void nextTick(() => {
    arrowScheduled = false
    measureArrows()
  })
}
watch(() => [inspection.active.value, hoverFrame.value, pinnedFrame.value, visibleFrames.value, positions.size, ...positions.values(), zoom.value, panOffset.x, panOffset.y, getActiveDragKey(), getDragDelta(getActiveDragKey() ?? '')], scheduleArrows, { immediate: true })
useEventListener(viewport, 'scroll', scheduleArrows, { capture: true })
</script>

<template>
  <section class="scope-layers-view" :class="{ compact }" data-testid="scope-layers-view">
    <ScopeToolbar
      :frames="frames" :overview="overview" :focused-key="focusedFrame?.key" :status="status"
      @follow="show(false)" @overview="show(true)" @focus-call="show(false, $event)"
      @zoom-in="zoomBy('in')" @zoom-out="zoomBy('out')" @reset="resetLayout"
    />
    <div ref="viewport" class="scope-viewport" role="region" aria-label="Scope layers" tabindex="0" @keydown.self="pan">
      <div class="scope-pan-surface" aria-hidden="true" />
      <div ref="content" class="scope-content" :style="{ transform: `translate(${panOffset.x}px, ${panOffset.y}px) scale(${zoom})` }">
        <div v-for="frame in visibleFrames" :key="frame.key" class="scope-frame" :data-frame-key="frame.key" :data-active="frame.active" :style="{ transform: `translate(${frame.x + frame.rect.x}px, ${frame.y + frame.rect.y}px)`, width: `${frame.rect.width}px`, height: `${frame.rect.height}px` }">
          <button
            v-if="overview && frame.rect.width * zoom >= 24 && frame.rect.height * zoom >= 24"
            class="frame-heading" :class="{ miniature }" type="button"
            :aria-label="`Inspect ${frame.label}`" :title="frame.label"
            :style="{ transform: `translateX(-50%) scale(${1 / zoom})`, width: `${frame.rect.width * zoom}px`, height: miniature ? `${frame.rect.height * zoom}px` : undefined }"
            @click="inspectCall(frame.key)"
          >
            <span v-if="layout.headingSpace * zoom >= 32 && frame.rect.width * zoom >= 44">
              {{ frame.compactLabel && frame.rect.width * zoom < frame.label.length * 7 + 12 ? frame.compactLabel : frame.label }}
            </span>
          </button>
          <div class="scope-origin" :inert="miniature" :style="{ transform: `translate(${-frame.rect.x}px, ${-frame.rect.y}px)` }">
            <div v-for="(layer, i) in frame.layers.toReversed()" :key="layer.key" :data-scope-key="layer.key" class="scope-boundary" :class="{ global: layer.kind === 'global', current: layer.current, suspended: !frame.active && !!activeFrame }" :style="{ left: `${layer.rect.x}px`, top: `${layer.rect.y}px`, width: `${layer.rect.width}px`, height: `${layer.rect.height}px`, zIndex: i }">
              <span class="scope-label">{{ layer.kind === 'global' ? 'Global · shared' : layer.label }}</span>
            </div>
            <div v-for="token in frame.tokens" :key="token.key" :data-token-key="`${frame.key}/${token.node.loc.key}`" :data-loc-key="token.node.loc.key" :data-return-value="token.returning" class="scope-token" :style="{ transform: `translate(${position(frame, token).x}px, ${position(frame, token).y}px)`, left: `${-token.width / 2}px`, top: `${-token.height / 2}px`, zIndex: frame.layers.length + 1 }" @pointerenter="onContext(frame, token.node)" @pointerleave="onLeave" @focusin="onContext(frame)" @click.capture="onContext(frame)">
              <ScopeValue :node="token.node" :miniature="miniature" :kind="token.kind" :drag-key="token.key" :suppress-click="didDrag" @measure="measure(token.node.loc.key, $event)" @move="(dx, dy) => moveToken(token.key, dx, dy)" @arrange="arrangingKey = arrangingKey === token.key ? null : token.key" />
            </div>
          </div>
        </div>
        <svg class="reference-overlay" aria-hidden="true">
          <CanvasArrow v-for="arrow in arrows" :key="arrow.id" v-bind="arrow" direction="dynamic" color="var(--access-write)" highlighted data-testid="scope-layer-reference" @hover-field="inspectArrow($event, arrow.frameKey)" />
        </svg>
      </div>
      <p v-if="!layout.frames.length && !status" class="m-8 text-center text-xs text-slate-600 dark:text-slate-300">
        Step or run to inspect scopes and objects.
      </p>
    </div>
    <footer class="scope-footer">
      <div v-if="arranging" class="move-controls" role="group" :aria-label="`Move ${arranging.node.label}`">
        <span>{{ arranging.node.label }}</span>
        <button type="button" aria-label="Move left" @click="moveToken(arranging.key, -15, 0)">
          ←
        </button>
        <button type="button" aria-label="Move up" @click="moveToken(arranging.key, 0, -15)">
          ↑
        </button>
        <button type="button" aria-label="Move down" @click="moveToken(arranging.key, 0, 15)">
          ↓
        </button>
        <button type="button" aria-label="Move right" @click="moveToken(arranging.key, 15, 0)">
          →
        </button>
        <button type="button" @click="arrangingKey = null">
          Done
        </button>
      </div>
      <div class="sr-only" role="status">
        {{ moveAnnouncement }}
      </div>
    </footer>
    <StoreStatus />
  </section>
</template>

<style scoped>
.scope-layers-view {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}
.compact {
  --binding-width: 116px;
}
.scope-viewport:focus-visible {
  outline: 2px solid var(--access-write);
  outline-offset: -2px;
}
.scope-viewport {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow: hidden;
  background: radial-gradient(#9ca3af20 0.8px, transparent 0.8px);
  background-size: 18px 18px;
}
.scope-pan-surface {
  position: absolute;
  inset: 0;
  touch-action: none;
}
.scope-content {
  position: absolute;
  left: 0;
  top: 0;
  transform-origin: 0 0;
}
.scope-origin {
  position: absolute;
  left: 0;
  top: 0;
}
.scope-frame {
  position: absolute;
  left: 0;
  top: 0;
}
.frame-heading {
  position: absolute;
  z-index: 1;
  left: 50%;
  bottom: 100%;
  transform-origin: center bottom;
  height: 28px;
  border-radius: 6px;
  font: 600 12px sans-serif;
  color: #475569;
  cursor: pointer;
}
.frame-heading.miniature {
  bottom: 0;
}
.frame-heading span {
  display: block;
  line-height: 28px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.frame-heading.miniature span {
  position: absolute;
  inset: auto 0 100%;
}
.frame-heading:hover,
.frame-heading:focus-visible {
  background: #9ca3af25;
}
.scope-frame[data-active='true'] .frame-heading span {
  color: #116344;
  text-decoration: underline 2px;
  text-underline-offset: 3px;
}
.dark .frame-heading {
  color: #cbd5e1;
}
.dark .scope-frame[data-active='true'] .frame-heading span {
  color: #86efac;
}
.scope-boundary {
  position: absolute;
  border: 1px solid #a78bfa65;
  border-radius: 18px;
  background: #a78bfa05;
  touch-action: none;
}
.scope-boundary.global {
  border-color: #6394bf65;
  background: #6394bf08;
}
.scope-boundary.current {
  border: 2px solid #4d9375;
}
.scope-boundary.suspended {
  opacity: 0.55;
}
.scope-label {
  display: block;
  padding: 8px 14px;
  font: 0.75rem monospace;
  color: #7040b4;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.global .scope-label {
  color: #32618c;
}
.dark .scope-label {
  color: #c4b5fd;
}
.dark .global .scope-label {
  color: #93c5fd;
}
.scope-token {
  position: absolute;
}
.reference-overlay {
  position: absolute;
  left: 0;
  top: 0;
  width: 1px;
  height: 1px;
  overflow: visible;
  pointer-events: none;
  z-index: 100;
}
.move-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  padding: 4px 10px;
  font: 0.75rem monospace;
}
.move-controls button {
  min-width: 24px;
  min-height: 24px;
  border: 1px solid #9ca3af60;
  border-radius: 4px;
}
@media (pointer: coarse) {
  .move-controls button {
    min-width: 44px;
    min-height: 44px;
  }
}
</style>
