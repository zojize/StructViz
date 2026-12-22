import type { ValueNode, ValueScopeStack, ValuesLens } from '~/language-support/contract/values'
import { scopeEntries } from '~/visualization/values'

/** A projection of the store; object placement does not imply scope ownership. */
export interface ScopeLayer {
  key: string
  label: string
  current: boolean
  kind: 'global' | 'local'
  bindings: readonly ValueNode[]
  returnValue?: ValueNode
  objects: ValueNode[]
}

export interface ScopeFrame {
  key: string
  label: string
  compactLabel?: string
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
  returning?: boolean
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
      for (const child of node.children())
        pending.push(child)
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
  const globalObjects = referenced(scopeEntries(stack.global))
  const visibleAnywhere = new Set<string>()
  const frames = stack.frames.map((frame): ScopeFrame => {
    const placed = new Set<string>()
    const layers = [stack.global, ...frame.scopes].map((scope, index): ScopeLayer => {
      const bindings = scopeEntries(scope)
      const reachable = index === 0 ? globalObjects : referenced(bindings)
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
        bindings,
        returnValue: scope.returnValue,
        objects,
      }
    })
    return { key: frame.key, label: frame.label, compactLabel: frame.compactLabel, active: frame.key === stack.activeFrameKey, layers }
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
const FRAME_GAP = 64

interface PackedTokens { width: number, height: number, tokens: ScopeToken[] }

function packTokens(frame: ScopeFrame, layer: ScopeLayer, nodes: readonly ValueNode[], kind: ScopeToken['kind'], sizes: ReadonlyMap<string, ScopeSize>, widthLimit: number): PackedTokens {
  let x = 0
  let y = 0
  let rowHeight = 0
  let width = 0
  const tokens: ScopeToken[] = []
  const rowEnds: number[] = []
  for (const node of nodes) {
    const measured = sizes.get(node.loc.key)
    const size = measured && measured.width > 0 && measured.height > 0
      ? measured
      : { width: kind === 'binding' ? 120 : 210, height: kind === 'binding' ? 48 : 90 }
    if (x > 0 && x + size.width > widthLimit) {
      rowEnds.push(tokens.length)
      y += rowHeight + GAP
      x = 0
      rowHeight = 0
    }
    tokens.push({
      key: JSON.stringify([frame.key, layer.key, node.loc.key]),
      node,
      layerKey: layer.key,
      kind,
      returning: node === layer.returnValue || undefined,
      x: x + size.width / 2,
      y: y + size.height / 2,
      ...size,
    })
    rowHeight = Math.max(rowHeight, size.height)
    width = Math.max(width, x + size.width)
    x += size.width + GAP
  }
  let start = 0
  for (const end of [...rowEnds, tokens.length]) {
    const last = tokens[end - 1]
    if (!last)
      break
    const offset = (width - last.x - last.width / 2) / 2
    for (; start < end; start++)
      tokens[start].x += offset
  }
  return { width, height: tokens.length ? y + rowHeight : 0, tokens }
}

function packLayer(frame: ScopeFrame, layer: ScopeLayer, sizes: ReadonlyMap<string, ScopeSize>, widthLimit: number): PackedTokens {
  const entries = layer.returnValue ? [...layer.bindings.filter(entry => entry !== layer.returnValue), layer.returnValue] : layer.bindings
  const bindings = packTokens(frame, layer, entries, 'binding', sizes, widthLimit)
  const objects = packTokens(frame, layer, layer.objects, 'object', sizes, widthLimit)
  const objectY = bindings.height + (bindings.tokens.length && objects.tokens.length ? GAP : 0)
  const width = Math.max(bindings.width, objects.width)
  for (const token of bindings.tokens)
    token.x += (width - bindings.width) / 2
  for (const token of objects.tokens) {
    token.x += (width - objects.width) / 2
    token.y += objectY
  }
  return {
    width,
    height: objectY + objects.height,
    tokens: [...bindings.tokens, ...objects.tokens],
  }
}

/**
 * Pack each layer above its parent rectangle. Content determines every boundary,
 * so large arrays, long calls and deep blocks do not overlap their inner scopes.
 * All rectangles and token centers are local to the frame's global center.
 */
export function layoutScopeFrames(frames: readonly ScopeFrame[], sizes: ReadonlyMap<string, ScopeSize> = new Map(), compact = false, viewport?: ScopeSize) {
  const padding = compact ? 16 : 24
  const labelHeight = compact ? 26 : 34
  const rowWidth = compact ? 256 : 460
  const layouts = frames.map((frame): ScopeFrameLayout => {
    let innerRect: ScopeRect | undefined
    const layers: ScopeLayerLayout[] = []
    const tokens: ScopeToken[] = []
    for (const layer of frame.layers) {
      const content = packLayer(frame, layer, sizes, Math.max(rowWidth, (innerRect?.width ?? 0) - 2 * padding))
      let rect: ScopeRect
      let contentTop: number
      if (!innerRect) {
        const width = Math.max(compact ? 256 : 320, content.width + 2 * padding)
        const height = Math.max(compact ? 76 : 140, content.height + 2 * padding + labelHeight)
        rect = { x: -width / 2, y: -height / 2, width, height }
        contentTop = rect.y + labelHeight + padding
      }
      else {
        const width = Math.max(innerRect.width + 2 * padding, content.width + 2 * padding)
        const bandHeight = content.height + 2 * padding + labelHeight
        rect = {
          x: -width / 2,
          y: innerRect.y - bandHeight,
          width,
          height: innerRect.height + bandHeight + padding,
        }
        contentTop = rect.y + labelHeight + padding
      }
      tokens.push(...content.tokens.map(token => ({ ...token, x: token.x - content.width / 2, y: token.y + contentTop })))
      layers.push({ ...layer, rect, innerRect })
      innerRect = rect
    }
    return { ...frame, x: 0, y: 0, rect: innerRect ?? { x: -160, y: -70, width: 320, height: 140 }, layers, tokens }
  })
  return positionCalls(layouts, viewport)
}

/**
 * Select the grid that fits the largest cards. The heading stays at screen
 * size until the rows are too small to fit a separate tap target.
 */
function positionCalls(frames: ScopeFrameLayout[], viewport?: ScopeSize) {
  const rowsFor = (columns: number) => {
    const rows = []
    for (let i = 0; i < frames.length; i += columns) {
      const group = frames.slice(i, i + columns)
      rows.push({
        frames: group,
        width: group.reduce((sum, frame) => sum + frame.rect.width + FRAME_GAP, 0),
        height: Math.max(...group.map(frame => frame.rect.height)) + 32,
      })
    }
    return rows
  }
  const vw = Math.max(1, (viewport?.width ?? Infinity) - 16)
  const vh = Math.max(1, (viewport?.height ?? Infinity) - 16)
  let best = { rows: [] as ReturnType<typeof rowsFor>, scale: 0, headingSpace: 64, width: 360 }
  for (let columns = frames.length; columns > 0; columns--) {
    const rows = rowsFor(columns)
    const width = Math.max(360, ...rows.map(r => r.width))
    const height = rows.reduce((sum, r) => sum + r.height, 0)
    const heading = Math.min(38, vh / rows.length / 3)
    const scale = Math.min(1, vw / width, vh / (height + rows.length * 64), (vh - rows.length * heading) / height)
    if (scale > best.scale)
      best = { rows, scale, width, headingSpace: Math.max(64, heading / scale) }
    if (scale === 1)
      break
  }
  const { width, rows, headingSpace } = best
  let y = 0
  for (const group of rows) {
    let x = (width - group.width + FRAME_GAP) / 2
    y += headingSpace
    for (const frame of group.frames) {
      frame.x = x - frame.rect.x
      frame.y = y - frame.rect.y
      x += frame.rect.width + FRAME_GAP
    }
    y += group.height
  }
  return { frames, width, height: Math.max(240, y), headingSpace }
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
  const top = outer.y + halfH + 32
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
