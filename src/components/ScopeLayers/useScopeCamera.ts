import type { Ref, ShallowRef } from 'vue'
import type { ScopeFrameLayout } from './model'
import { useEventListener, useResizeObserver } from '@vueuse/core'
import { computed, nextTick, shallowRef, watch } from 'vue'
import { usePannableCanvas } from '~/composables/usePannableCanvas'
import { useActiveAdapter } from '~/language-support/injection'

interface Scene {
  frames: ScopeFrameLayout[]
  width: number
  height: number
}

/** Keep the focused frame at its natural scale. Only the overview shrinks the whole stack. */
export function useScopeCamera(
  viewport: Readonly<ShallowRef<HTMLElement | null>>,
  layout: Readonly<ShallowRef<Scene>>,
  overview: Ref<boolean>,
  moveToken: (key: string, dx: number, dy: number) => void,
) {
  const adapter = useActiveAdapter()
  const selectedKey = shallowRef<string>()
  const manual = shallowRef(false)
  const activeFrame = computed(() => layout.value.frames.find(frame => frame.active))
  const focusedFrame = computed(() => {
    const frames = layout.value.frames
    return frames.find(frame => frame.key === selectedKey.value) ?? activeFrame.value ?? frames.at(-1)
  })
  const visibleFrames = computed(() => overview.value ? layout.value.frames : focusedFrame.value ? [focusedFrame.value] : [])
  const canvas = usePannableCanvas({
    canvasRef: viewport,
    ignorePanSelector: '[data-token-key]',
    minZoom: 0.001,
    hasContent: () => !!visibleFrames.value.length,
    contentBounds: () => {
      const frame = !overview.value && focusedFrame.value
      const minX = frame ? frame.x + frame.rect.x : 0
      const minY = frame ? frame.y + frame.rect.y : 0
      const size = frame ? frame.rect : layout.value
      return { minX, minY, maxX: minX + size.width, maxY: minY + size.height, maxItemW: 220, maxItemH: 300 }
    },
    onDragEnd: moveToken,
  })
  const { panOffset, zoom, setZoom } = canvas

  // A large frame can extend beyond the canvas. Keep the actual operand
  // visible, including a field inside a separately scrolling object card.
  function revealAccess() {
    const surface = viewport.value
    if (!surface || manual.value || overview.value || selectedKey.value || !surface.clientWidth)
      return
    const target = surface.querySelector<HTMLElement>('[data-return-value]')
      ?? surface.querySelector<HTMLElement>('[data-store-access~="write"]')
      ?? surface.querySelector<HTMLElement>('[data-store-access~="read"]')
    if (!target)
      return
    const card = target.closest<HTMLElement>('[data-scope-scroll]')
    if (card) {
      const clip = card.getBoundingClientRect()
      const field = target.getBoundingClientRect()
      if (field.top < clip.top)
        card.scrollTop -= clip.top - field.top + 4
      else if (field.bottom > clip.bottom)
        card.scrollTop += field.bottom - clip.bottom + 4
    }
    const box = surface.getBoundingClientRect()
    const token = target.closest<HTMLElement>('[data-token-key]')!
    const bounds = token.getBoundingClientRect()
    const rect = bounds.height < box.height - 24 ? bounds : target.getBoundingClientRect()
    if (rect.bottom > box.bottom - 12)
      panOffset.y -= rect.bottom - box.bottom + 12
    else if (rect.top < box.top + 12)
      panOffset.y += box.top + 12 - rect.top
    if (rect.right > box.right - 12)
      panOffset.x -= rect.right - box.right + 12
    else if (rect.left < box.left + 12)
      panOffset.x += box.left + 12 - rect.left
  }

  function fit() {
    const surface = viewport.value
    if (!surface || !surface.clientWidth || !surface.clientHeight || manual.value)
      return
    const vw = surface.clientWidth
    const vh = surface.clientHeight
    surface.scrollLeft = 0
    surface.scrollTop = 0
    const frame = !overview.value && focusedFrame.value
    if (frame) {
      setZoom(1)
      panOffset.x = vw / 2 - frame.x
      panOffset.y = Math.max(12, (vh - frame.rect.height) / 2) - frame.y - frame.rect.y
      void nextTick(revealAccess)
    }
    else {
      const { width, height } = layout.value
      setZoom(Math.min(1, (vw - 16) / width, (vh - 16) / height))
      panOffset.x = (vw - width * zoom.value) / 2
      panOffset.y = (vh - height * zoom.value) / 2
    }
  }

  function show(all: boolean, frameKey?: string) {
    overview.value = all
    selectedKey.value = frameKey === activeFrame.value?.key ? undefined : frameKey
    manual.value = false
    void nextTick(fit)
  }
  function zoomBy(direction: 'in' | 'out') {
    manual.value = true
    if (direction === 'in')
      canvas.zoomIn()
    else
      canvas.zoomOut()
  }
  function pan(event: KeyboardEvent) {
    const directions: Record<string, [number, number]> = { ArrowLeft: [50, 0], ArrowRight: [-50, 0], ArrowUp: [0, 50], ArrowDown: [0, -50] }
    const delta = directions[event.key]
    if (!delta)
      return
    event.preventDefault()
    manual.value = true
    panOffset.x += delta[0]
    panOffset.y += delta[1]
    canvas.clampPan()
  }

  watch(() => adapter.value.version.value, () => {
    if (selectedKey.value)
      show(false)
  })
  watch(() => activeFrame.value?.key, () => {
    if (!overview.value)
      manual.value = false
  })
  watch([layout, focusedFrame, overview], fit, { flush: 'post' })
  useResizeObserver(viewport, fit)
  watch(canvas.isPanning, (panning) => {
    if (panning)
      manual.value = true
  })
  useEventListener(viewport, 'wheel', () => manual.value = true)
  useEventListener(viewport, 'scroll', () => {
    const surface = viewport.value
    if (!surface || (!surface.scrollLeft && !surface.scrollTop))
      return
    // Focus can cause native scrolling even with overflow hidden.
    manual.value = true
    panOffset.x -= surface.scrollLeft
    panOffset.y -= surface.scrollTop
    surface.scrollLeft = 0
    surface.scrollTop = 0
  })
  return { ...canvas, activeFrame, focusedFrame, visibleFrames, show, zoomBy, pan }
}
