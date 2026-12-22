<script setup lang="ts">
import type { ScopeFrameLayout, ScopeSize, ScopeToken } from './model'
import type { Loc, ValueNode } from '~/language-support/contract/values'
import { useEventListener, useResizeObserver } from '@vueuse/core'
import { computed, nextTick, reactive, shallowRef, useTemplateRef, watch } from 'vue'
import CanvasArrow from '~/components/CanvasArrow.vue'
import { useObjectInspection } from '~/composables/useObjectInspection'
import { usePannableCanvas } from '~/composables/usePannableCanvas'
import { useActiveAdapter } from '~/language-support/injection'
import { buildScopeFrames, constrainScopePosition, layoutScopeFrames } from './model'
import ScopeValue from './ScopeValue.vue'

const adapter = useActiveAdapter()
const inspection = useObjectInspection()!
const viewport = useTemplateRef<HTMLElement>('viewport')
const content = useTemplateRef<HTMLElement>('content')
const sizes = reactive(new Map<string, ScopeSize>())
const positions = reactive(new Map<string, { x: number, y: number }>())
const hoverFrame = shallowRef<string | null>(null)
const pinnedFrame = shallowRef<string | null>(null)
const focusActive = shallowRef(false)
const manualCamera = shallowRef(false)
const arrangingKey = shallowRef<string | null>(null)
const moveAnnouncement = shallowRef('')
const frames = computed(() => {
  const values = adapter.value.values
  const stack = values?.scopeStack?.()
  return values && stack ? buildScopeFrames(stack, values) : []
})
const layout = computed(() => layoutScopeFrames(frames.value, sizes))
const activeFrame = computed(() => layout.value.frames.find(frame => frame.active))
const roots = computed(() => adapter.value.values?.roots() ?? [])
const objectCount = computed(() => roots.value.filter(node => node.scope === 'heap').length)
const executionLabel = computed(() => activeFrame.value?.label ?? (adapter.value.state.error ? 'Execution stopped' : roots.value.length ? 'Program finished' : 'Step or run to begin'))
const tokenIndex = computed(() => new Map(layout.value.frames.flatMap(frame => frame.tokens.map(token => [token.key, { frame, token }] as const))))
const arranging = computed(() => arrangingKey.value ? tokenIndex.value.get(arrangingKey.value)?.token : undefined)
const { panOffset, zoom, didDrag, getDragDelta, getActiveDragKey, setZoom, zoomIn, zoomOut, cancelDrag } = usePannableCanvas({
  canvasRef: viewport,
  ignorePanSelector: '[data-token-key]',
  minZoom: 0.001,
  hasContent: () => frames.value.length > 0,
  contentBounds: () => ({ minX: 0, minY: 0, maxX: layout.value.width, maxY: layout.value.height, maxItemW: 220, maxItemH: 300 }),
  onDragEnd: moveToken,
})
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
function fit(active = focusActive.value) {
  focusActive.value = active
  manualCamera.value = false
  const element = viewport.value
  if (!element || !element.clientWidth || !element.clientHeight)
    return
  element.scrollLeft = 0
  element.scrollTop = 0
  const frame = active ? activeFrame.value ?? layout.value.frames[0] : undefined
  const bounds = frame
    ? { x: frame.x + frame.rect.x - 24, y: frame.y + frame.rect.y - 52, width: frame.rect.width + 48, height: frame.rect.height + 84 }
    : { x: 0, y: 0, width: layout.value.width, height: layout.value.height }
  const targetZoom = Math.min(1, (element.clientWidth - 24) / bounds.width, (element.clientHeight - 24) / bounds.height)
  setZoom(targetZoom)
  panOffset.x = (element.clientWidth - bounds.width * zoom.value) / 2 - bounds.x * zoom.value
  panOffset.y = (element.clientHeight - bounds.height * zoom.value) / 2 - bounds.y * zoom.value
}
function resetLayout() {
  positions.clear()
  fit()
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
function clearViewState() {
  positions.clear()
  sizes.clear()
  hoverFrame.value = null
  pinnedFrame.value = null
  manualCamera.value = false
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
watch(() => [layout.value.width, layout.value.height, activeFrame.value?.key], async () => {
  await nextTick()
  if (!manualCamera.value)
    fit()
}, { immediate: true })
useResizeObserver(viewport, () => {
  if (!manualCamera.value)
    fit()
  scheduleArrows()
})
useEventListener(viewport, 'pointerdown', (event) => {
  if (!(event.target as HTMLElement).closest('[data-token-key]'))
    manualCamera.value = true
})
useEventListener(viewport, 'wheel', () => manualCamera.value = true)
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
  isSelf: boolean
}
const arrows = shallowRef<ReferenceArrow[]>([])
function tokenElement(frameKey: string, loc: Loc) {
  return Array.from(content.value?.querySelectorAll<HTMLElement>('[data-token-key]') ?? [])
    .find(element => element.dataset.tokenKey === `${frameKey}/${loc.key}`)
}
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
  const frame = layout.value.frames.find(frame => frame.key === preferred && owns(frame))
    ?? layout.value.frames.find(frame => frame.active && owns(frame))
    ?? layout.value.frames.find(owns)
  if (!frame) {
    arrows.value = []
    return
  }
  const references = selected.pointer
    ? (selected.pointer.isNull ? [] : [selected])
    : selected.scope === 'heap' ? adapter.value.values?.referrersOf(selected.loc) ?? [] : []
  const result: ReferenceArrow[] = []
  for (const reference of references) {
    const target = reference.pointer?.targetRoot
    if (!target)
      continue
    const sourceElement = tokenElement(frame.key, reference.root.loc)
    const targetElement = tokenElement(frame.key, target.loc)
    if (!sourceElement || !targetElement)
      continue
    const field = reference.loc.key === reference.root.loc.key
      ? undefined
      : Array.from(sourceElement.querySelectorAll<HTMLElement>('[data-field-addr]')).find(element => element.dataset.fieldAddr === reference.loc.key)
    if (field && !visible(field))
      continue
    const from = sceneRect(sourceElement.querySelector<HTMLElement>('[data-scope-scroll], .binding-value') ?? sourceElement)
    const to = sceneRect(targetElement.querySelector<HTMLElement>('[data-scope-scroll], .binding-value') ?? targetElement)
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
watch(() => [inspection.active.value, hoverFrame.value, pinnedFrame.value, layout.value, positions.size, ...positions.values(), zoom.value, panOffset.x, panOffset.y, getActiveDragKey(), getDragDelta(getActiveDragKey() ?? '')], scheduleArrows, { immediate: true })
useEventListener(viewport, 'scroll', (event) => {
  const surface = viewport.value
  if (surface && event.target === surface && (surface.scrollLeft || surface.scrollTop)) {
    // Native focus navigation may scroll overflow:hidden. Fold that into the
    // camera so subsequent zoom/pan gestures keep the same coordinate system.
    manualCamera.value = true
    panOffset.x -= surface.scrollLeft
    panOffset.y -= surface.scrollTop
    surface.scrollLeft = 0
    surface.scrollTop = 0
  }
  scheduleArrows()
}, { capture: true })
const status = computed(() => {
  const node = inspection.active.value
  if (!node)
    return 'Hover to trace · click to pin · use handles to arrange'
  return `${node.label} ${node.pointer?.targetRoot ? `→ ${node.pointer.targetRoot.loc.key}` : `= ${node.display || node.loc.key}`}`
})
</script>

<template>
  <section class="scope-layers-view" data-testid="scope-layers-view">
    <header class="scope-toolbar">
      <div class="min-w-0 flex items-center gap-1.5 text-[11px]">
        <span v-if="activeFrame" class="h-1.5 w-1.5 flex-shrink-0 rounded-full bg-vitesse" />
        <span class="truncate text-vitesse">{{ executionLabel }}</span>
        <span class="ml-1 whitespace-nowrap text-[10px] text-gray-400">{{ objectCount }} objects</span>
      </div>
      <div class="toolbar-group flex-shrink-0">
        <button class="view-button" :aria-pressed="!focusActive" @click="fit(false)">
          All calls
        </button>
        <button class="view-button" :aria-pressed="focusActive" @click="fit(true)">
          Active call
        </button>
        <button class="icon-btn" title="Zoom out" @click="manualCamera = true; zoomOut()">
          <span class="i-carbon-zoom-out" />
        </button>
        <button class="icon-btn" title="Zoom in" @click="manualCamera = true; zoomIn()">
          <span class="i-carbon-zoom-in" />
        </button>
        <button class="icon-btn" title="Reset scope layout" @click="resetLayout">
          <span class="i-carbon-reset" />
        </button>
      </div>
    </header>
    <div ref="viewport" class="scope-viewport">
      <div class="scope-pan-surface" aria-hidden="true" />
      <div ref="content" class="scope-content" :style="{ transform: `translate(${panOffset.x}px, ${panOffset.y}px) scale(${zoom})` }">
        <div v-for="frame in layout.frames" :key="frame.key" class="scope-frame" :data-frame-key="frame.key" :data-active="frame.active" :style="{ transform: `translate(${frame.x + frame.rect.x}px, ${frame.y + frame.rect.y}px)`, width: `${frame.rect.width}px`, height: `${frame.rect.height}px` }">
          <div class="scope-origin" :style="{ transform: `translate(${-frame.rect.x}px, ${-frame.rect.y}px)` }">
            <div class="frame-heading" :style="{ left: `${frame.rect.x}px`, top: `${frame.rect.y - 42}px`, width: `${frame.rect.width}px` }">
              <strong>{{ frame.label }}</strong><span :class="frame.active ? 'text-vitesse' : 'text-gray-400'">{{ frame.active ? '● Current' : activeFrame ? 'Suspended' : '' }}</span>
            </div>
            <div v-for="(layer, i) in [...frame.layers].reverse()" :key="layer.key" :data-scope-key="layer.key" class="scope-boundary" :class="{ global: layer.kind === 'global', current: layer.current, suspended: !frame.active && !!activeFrame }" :style="{ left: `${layer.rect.x}px`, top: `${layer.rect.y}px`, width: `${layer.rect.width}px`, height: `${layer.rect.height}px`, zIndex: i }">
              <span class="scope-label">{{ layer.kind === 'global' ? 'Global · shared' : layer.label }}</span>
            </div>
            <div v-for="token in frame.tokens" :key="token.key" :data-token-key="`${frame.key}/${token.node.loc.key}`" :data-loc-key="token.node.loc.key" class="scope-token" :style="{ transform: `translate(${position(frame, token).x}px, ${position(frame, token).y}px)`, left: `${-token.width / 2}px`, top: `${-token.height / 2}px`, zIndex: frame.layers.length + 1 }" @pointerenter="onContext(frame, token.node)" @pointerleave="onLeave" @focusin="onContext(frame)" @click.capture="onContext(frame)">
              <ScopeValue :node="token.node" :kind="token.kind" :drag-key="token.key" :suppress-click="didDrag" @measure="measure(token.node.loc.key, $event)" @move="(dx, dy) => moveToken(token.key, dx, dy)" @arrange="arrangingKey = arrangingKey === token.key ? null : token.key" />
            </div>
          </div>
        </div>
        <svg class="reference-overlay" aria-label="Inspected references">
          <CanvasArrow v-for="arrow in arrows" :key="arrow.id" v-bind="arrow" direction="dynamic" highlighted data-testid="scope-layer-reference" @hover-field="inspectArrow($event, arrow.frameKey)" />
        </svg>
      </div>
      <p v-if="!layout.frames.length" class="m-8 text-center text-xs text-gray-400">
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
      <div class="flex items-center justify-between gap-2" role="status">
        <span class="truncate">{{ status }}</span><button v-if="inspection.pinned.value" class="whitespace-nowrap text-purple-400" @click="inspection.clear()">
          Clear pin ×
        </button>
      </div>
      <div class="mt-1 text-[9px] text-gray-400">
        Global centers share identities · object placement does not imply scope ownership
      </div>
    </footer>
  </section>
</template>

<style scoped>
.scope-layers-view {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}
.scope-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 10px;
  border-bottom: 1px solid #9ca3af25;
}
.view-button {
  padding: 4px 6px;
  font-size: 10px;
  color: #9ca3af;
  border-radius: 4px;
  white-space: nowrap;
}
.view-button[aria-pressed='true'] {
  color: #4d9375;
  background: #4d937515;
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
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 3px;
  font: 12px sans-serif;
  color: #6b7280;
  touch-action: none;
}
.frame-heading span {
  font-size: 9px;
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
  padding: 10px 18px;
  font: 11px monospace;
  color: #9873df;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.global .scope-label {
  color: #6394bf;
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
.scope-footer {
  padding: 8px 12px;
  border-top: 1px solid #9ca3af25;
  font: 10px monospace;
  color: #9873df;
}
.move-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  margin-bottom: 6px;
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
.dark .frame-heading {
  color: #afb5c1;
}
@media (max-width: 600px) {
  .scope-toolbar {
    align-items: start;
    flex-direction: column;
  }
}
</style>
