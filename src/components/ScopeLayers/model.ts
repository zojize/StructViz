import type { ValueNode, ValueScopeStack, ValuesLens } from '~/language-support/contract/values'

/** A projection of the store; object placement does not imply scope ownership. */
export interface ScopeLayer {
  key: string
  label: string
  current: boolean
  kind: 'global' | 'local'
  bindings: readonly ValueNode[]
  objects: ValueNode[]
}

export interface ScopeFrame {
  key: string
  label: string
  active: boolean
  layers: ScopeLayer[]
}

export interface ScopePoint { x: number, y: number }
export interface ScopeSize { width: number, height: number }
export interface ScopeRect extends ScopePoint, ScopeSize {}
export interface ScopeToken extends ScopePoint, ScopeSize {
  key: string
  node: ValueNode
  layerKey: string
  kind: 'binding' | 'object'
}
export interface ScopeLayerLayout extends ScopeLayer {
  rect: ScopeRect
  innerRect?: ScopeRect
}
export interface ScopeFrameLayout extends Omit<ScopeFrame, 'layers'>, ScopePoint {
  /** Outer boundary in frame-local coordinates. x/y above are its scene origin. */
  rect: ScopeRect
  layers: ScopeLayerLayout[]
  tokens: ScopeToken[]
}

/**
 * Place reachable objects in the first visible layer that can reach them. Each
 * object occurs once per frame, while global projections retain the same Locs.
 * References are followed independently of containment, so cycles remain finite.
 */
export function buildScopeFrames(stack: ValueScopeStack, values: ValuesLens): ScopeFrame[] {
  const heap = new Map(values.roots().filter(node => node.scope === 'heap' && node.live).map(node => [node.loc.key, node]))
  function referenced(nodes: readonly ValueNode[]): Set<string> {
    const reached = new Set<string>()
    const visited = new Set<ValueNode>()
    const pending = [...nodes]
    for (let i = 0; i < pending.length; i++) {
      const node = pending[i]
      if (visited.has(node))
        continue
      visited.add(node)
      pending.push(...node.children())
      const pointer = node.pointer
      if (!pointer || pointer.isNull)
        continue
      const target = pointer.targetRoot ?? values.at(pointer.target)?.root
      if (!target || !heap.has(target.loc.key) || reached.has(target.loc.key))
        continue
      reached.add(target.loc.key)
      pending.push(heap.get(target.loc.key)!)
    }
    return reached
  }
  const globalObjects = referenced(stack.global.bindings)
  const visibleAnywhere = new Set<string>()
  const frames = stack.frames.map((frame): ScopeFrame => {
    const placed = new Set<string>()
    const layers = [stack.global, ...frame.scopes].map((scope, index): ScopeLayer => {
      const reachable = index === 0 ? globalObjects : referenced(scope.bindings)
      const objects = [...heap.values()].filter(node => reachable.has(node.loc.key) && !placed.has(node.loc.key))
      for (const node of objects) {
        placed.add(node.loc.key)
        visibleAnywhere.add(node.loc.key)
      }
      return {
        key: scope.key,
        label: scope.label,
        kind: index === 0 ? 'global' : 'local',
        current: frame.key === stack.activeFrameKey && scope.key === stack.activeScopeKey,
        bindings: scope.bindings,
        objects,
      }
    })
    return { key: frame.key, label: frame.label, active: frame.key === stack.activeFrameKey, layers }
  })
  // A newly allocated return value or a constructor's temporary can be rooted
  // by the runtime before a visible binding receives it. Never hide it.
  const temporaryFrame = frames.find(frame => frame.active) ?? frames[0]
  const temporaryLayer = temporaryFrame?.layers.at(-1)
  if (temporaryLayer) {
    for (const object of heap.values()) {
      if (!visibleAnywhere.has(object.loc.key))
        temporaryLayer.objects.push(object)
    }
  }
  return frames
}

const GAP = 18
const PADDING = 24
const LABEL_HEIGHT = 34
const FRAME_GAP = 64

interface PackedTokens { width: number, height: number, tokens: ScopeToken[] }

function packTokens(frame: ScopeFrame, layer: ScopeLayer, nodes: readonly ValueNode[], kind: ScopeToken['kind'], sizes: ReadonlyMap<string, ScopeSize>, widthLimit: number): PackedTokens {
  let x = 0
  let y = 0
  let rowHeight = 0
  let width = 0
  const tokens: ScopeToken[] = []
  for (const node of nodes) {
    const measured = sizes.get(node.loc.key)
    const size = measured && measured.width > 0 && measured.height > 0
      ? measured
      : { width: kind === 'binding' ? 120 : 210, height: kind === 'binding' ? 48 : 90 }
    if (x > 0 && x + size.width > widthLimit) {
      y += rowHeight + GAP
      x = 0
      rowHeight = 0
    }
    tokens.push({
      key: JSON.stringify([frame.key, layer.key, node.loc.key]),
      node,
      layerKey: layer.key,
      kind,
      x: x + size.width / 2,
      y: y + size.height / 2,
      ...size,
    })
    rowHeight = Math.max(rowHeight, size.height)
    width = Math.max(width, x + size.width)
    x += size.width + GAP
  }
  return { width, height: tokens.length ? y + rowHeight : 0, tokens }
}

function packLayer(frame: ScopeFrame, layer: ScopeLayer, sizes: ReadonlyMap<string, ScopeSize>, widthLimit: number): PackedTokens {
  const bindings = packTokens(frame, layer, layer.bindings, 'binding', sizes, widthLimit)
  const objects = packTokens(frame, layer, layer.objects, 'object', sizes, widthLimit)
  const objectY = bindings.height + (bindings.tokens.length && objects.tokens.length ? GAP : 0)
  return {
    width: Math.max(bindings.width, objects.width),
    height: objectY + objects.height,
    tokens: [...bindings.tokens, ...objects.tokens.map(token => ({ ...token, y: token.y + objectY }))],
  }
}

/**
 * Pack each layer above its parent rectangle. Content determines every boundary,
 * so large arrays, long calls and deep blocks do not overlap their inner scopes.
 * All rectangles and token centers are local to the frame's global center.
 */
export function layoutScopeFrames(frames: readonly ScopeFrame[], sizes: ReadonlyMap<string, ScopeSize> = new Map()): { frames: ScopeFrameLayout[], width: number, height: number } {
  const layouts = frames.map((frame): ScopeFrameLayout => {
    let innerRect: ScopeRect | undefined
    const layers: ScopeLayerLayout[] = []
    const tokens: ScopeToken[] = []
    for (const layer of frame.layers) {
      const content = packLayer(frame, layer, sizes, Math.max(460, (innerRect?.width ?? 0) - 2 * PADDING))
      let rect: ScopeRect
      let contentTop: number
      if (!innerRect) {
        const width = Math.max(320, content.width + 2 * PADDING)
        const height = Math.max(140, content.height + 2 * PADDING + LABEL_HEIGHT)
        rect = { x: -width / 2, y: -height / 2, width, height }
        contentTop = rect.y + LABEL_HEIGHT + PADDING
      }
      else {
        const width = Math.max(innerRect.width + 2 * PADDING, content.width + 2 * PADDING)
        const bandHeight = content.height + 2 * PADDING + LABEL_HEIGHT
        rect = {
          x: -width / 2,
          y: innerRect.y - bandHeight,
          width,
          height: innerRect.height + bandHeight + PADDING,
        }
        contentTop = rect.y + LABEL_HEIGHT + PADDING
      }
      tokens.push(...content.tokens.map(token => ({ ...token, x: token.x - content.width / 2, y: token.y + contentTop })))
      layers.push({ ...layer, rect, innerRect })
      innerRect = rect
    }
    return { ...frame, x: 0, y: 0, rect: innerRect ?? { x: -160, y: -70, width: 320, height: 140 }, layers, tokens }
  })
  const height = Math.max(240, ...layouts.map(frame => frame.rect.height + 96))
  let x = 32
  for (const frame of layouts) {
    frame.x = x - frame.rect.x
    frame.y = 64 - frame.rect.y
    x += frame.rect.width + FRAME_GAP
  }
  return { frames: layouts, width: Math.max(360, x - FRAME_GAP + 32), height }
}

/**
 * Clamp a card's center to the rectangular scope layer. Outer padding keeps its
 * corners inside the rounded boundary; the inner gutter preserves membership.
 * Layout guarantees at least one fitting band for every measured token.
 */
export function constrainScopePosition(point: ScopePoint, size: ScopeSize, outer: ScopeRect, inner?: ScopeRect): ScopePoint {
  const halfW = size.width / 2
  const halfH = size.height / 2
  const left = outer.x + halfW + 16
  const right = outer.x + outer.width - halfW - 16
  const top = outer.y + halfH + 16
  const bottom = outer.y + outer.height - halfH - 16
  let x = Math.max(left, Math.min(right, point.x))
  let y = Math.max(top, Math.min(bottom, point.y))
  if (inner) {
    const innerLeft = inner.x - halfW - 8
    const innerRight = inner.x + inner.width + halfW + 8
    const innerTop = inner.y - halfH - 8
    const innerBottom = inner.y + inner.height + halfH + 8
    if (x > innerLeft && x < innerRight && y > innerTop && y < innerBottom) {
      const candidates = [
        ...(innerLeft >= left ? [{ x: innerLeft, y }] : []),
        ...(innerRight <= right ? [{ x: innerRight, y }] : []),
        ...(innerTop >= top ? [{ x, y: innerTop }] : []),
        ...(innerBottom <= bottom ? [{ x, y: innerBottom }] : []),
      ]
      candidates.sort((a, b) => Math.hypot(a.x - x, a.y - y) - Math.hypot(b.x - x, b.y - y))
      if (candidates[0]) {
        x = candidates[0].x
        y = candidates[0].y
      }
    }
  }
  return { x, y }
}
