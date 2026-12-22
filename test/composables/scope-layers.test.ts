import type { ScopeFrame, ScopePoint, ScopeRect, ScopeSize, ScopeToken } from '~/components/ScopeLayers/model'
import type { ValueNode, ValueScope, ValueScopeStack, ValuesLens } from '~/language-support/contract/values'
import { describe, expect, it } from 'vitest'
import { buildScopeFrames, constrainScopePosition, layoutScopeFrames } from '~/components/ScopeLayers/model'
import { referenceLane } from '~/components/ScopeLayers/referenceLane'

describe('scope reference paths', () => {
  const from = { x: 30, y: 0, w: 160, h: 48 }
  const to = { x: -115, y: 252, w: 210, h: 120 }
  const left = { x: -59, y: 155, w: 160, h: 48 }
  const right = { x: 119, y: 155, w: 160, h: 48 }
  it('uses the open gap between intervening bindings', () => {
    const x = referenceLane(from, to, [from, right, left, to])!
    expect(x).toBeGreaterThan(left.x + left.w)
    expect(x).toBeLessThan(right.x)
  })
  it('keeps a clear path direct and considers moved cards', () => {
    expect(referenceLane(from, to, [from, right, to])).toBeUndefined()
    const x = referenceLane(from, to, [left, right, { x: 45, y: 63, w: 120, h: 48 }])!
    expect(x < left.x || x > right.x + right.w).toBe(true)
  })
})

function value(key: string, options: { heap?: boolean, target?: ValueNode, children?: ValueNode[] } = {}): ValueNode {
  const children = options.children ?? []
  const node: ValueNode = {
    loc: { key, address: null },
    label: key,
    typeLabel: options.heap ? 'Object' : 'value',
    kind: options.target ? 'pointer' : options.heap ? 'struct' : 'int',
    size: 0,
    scope: options.heap ? 'heap' : 'local',
    live: true,
    display: options.target?.loc.key ?? '',
    pointer: options.target ? { target: options.target.loc, targetRoot: options.target, raw: null, isNull: false } : undefined,
    path: [],
    arity: children.length,
    children: () => children,
    descendants: () => children,
    get root() { return node },
  }
  return node
}
function scope(key: string, bindings: ValueNode[] = []): ValueScope {
  return { key, label: key, kind: key === 'global' ? 'global' : 'local', bindings }
}
function lens(roots: ValueNode[]): ValuesLens {
  return {
    roots: () => roots,
    at: loc => typeof loc === 'number' ? null : roots.find(node => node.loc.key === loc.key) ?? null,
    pointers: () => [],
    referrersOf: () => [],
  }
}
function stack(global: ValueScope, frames: { key: string, scopes: ValueScope[] }[]): ValueScopeStack {
  return {
    global,
    frames: frames.map(frame => ({ ...frame, label: frame.key })),
    activeFrameKey: frames.at(-1)?.key ?? null,
    activeScopeKey: frames.at(-1)?.scopes.at(-1)?.key ?? global.key,
  }
}
function box(point: ScopePoint, size: ScopeSize): ScopeRect {
  return { x: point.x - size.width / 2, y: point.y - size.height / 2, width: size.width, height: size.height }
}
function contains(outer: ScopeRect, inner: ScopeRect): boolean {
  return inner.x >= outer.x && inner.y >= outer.y
    && inner.x + inner.width <= outer.x + outer.width
    && inner.y + inner.height <= outer.y + outer.height
}
function overlaps(a: ScopeRect, b: ScopeRect): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x
    && a.y < b.y + b.height && a.y + a.height > b.y
}

function frameWith(bindings: ValueNode[], objects: ValueNode[], inner = false): ScopeFrame {
  return {
    key: 'call',
    label: 'call()',
    active: true,
    layers: [
      { key: 'global', label: 'Global', current: !inner, kind: 'global', bindings: inner ? [] : bindings, objects: inner ? [] : objects },
      ...(inner ? [{ key: 'body', label: 'Call', current: true, kind: 'local' as const, bindings, objects }] : []),
    ],
  }
}

describe('scope layer store projection', () => {
  it('mirrors global identities, follows shared cycles, and never duplicates aliases inside a frame', () => {
    const fieldsA: ValueNode[] = []
    const fieldsB: ValueNode[] = []
    const a = value('#a', { heap: true, children: fieldsA })
    const b = value('#b', { heap: true, children: fieldsB })
    fieldsA.push(value('#a.next', { target: b }))
    fieldsB.push(value('#b.next', { target: a }))
    const shared = value('shared', { target: a })
    const local = value('alias', { target: b })
    const frames = buildScopeFrames(stack(scope('global', [shared]), [{ key: 'module', scopes: [] }, { key: 'call', scopes: [scope('body', [local])] }]), lens([shared, local, a, b]))
    expect(frames.map(frame => frame.active)).toEqual([false, true])
    for (const frame of frames) {
      expect(frame.layers[0].objects).toEqual([a, b])
      expect(frame.layers.flatMap(layer => layer.objects)).toHaveLength(2)
    }
    expect(frames[1].layers[1].bindings).toEqual([local])
    expect(frames[1].layers[1].objects).toEqual([])
    expect(frames[1].layers.map(layer => layer.current)).toEqual([false, true])
  })

  it('follows fields that share their container location in byte-backed producers', () => {
    const target = value('#target', { heap: true })
    const firstField = value('#container', { target })
    const container = value('#container', { heap: true, children: [firstField] })
    const binding = value('head', { target: container })
    const frames = buildScopeFrames(stack(scope('global', [binding]), [{ key: 'module', scopes: [] }, { key: 'call', scopes: [scope('body')] }]), lens([binding, container, target]))
    expect(frames[0].layers[0].objects).toEqual([container, target])
  })

  it('moves an escaped object to the shared global projection and preserves it after return', () => {
    const object = value('#saved', { heap: true })
    const alias = value('block:alias', { target: object })
    const call = { key: 'call', scopes: [scope('body'), scope('block', [alias])] }
    const before = buildScopeFrames(stack(scope('global'), [{ key: 'module', scopes: [] }, call]), lens([alias, object]))
    expect(before[1].layers[2].objects).toEqual([object])
    expect(before[0].layers[0].objects).toEqual([])
    const result = value('result', { target: object })
    const after = buildScopeFrames(stack(scope('global', [result]), [{ key: 'module', scopes: [] }, call]), lens([result, alias, object]))
    expect(after[1].layers[2].objects).toEqual([])
    expect(after.map(frame => frame.layers[0].objects)).toEqual([[object], [object]])
    const returned = buildScopeFrames(stack(scope('global', [result]), [{ key: 'module', scopes: [] }]), lens([result, object]))
    expect(returned[0].layers[0].objects[0]).toBe(object)
  })

  it('keeps shadowed bindings separate and shows an unbound live temporary in the active layer', () => {
    const globalName = value('global:name')
    const localName = value('call:name')
    const blockName = value('block:name')
    const temporary = value('#temporary', { heap: true })
    const frames = buildScopeFrames(stack(scope('global', [globalName]), [{ key: 'call', scopes: [scope('body', [localName]), scope('block', [blockName])] }]), lens([globalName, localName, blockName, temporary]))
    expect(frames[0].layers.map(layer => layer.bindings[0])).toEqual([globalName, localName, blockName])
    expect(frames[0].layers[2].objects).toEqual([temporary])
    expect(frames[0].layers[0].objects).toEqual([])
  })

  it('does not import a suspended caller’s locals into a callee', () => {
    const privateObject = value('#private', { heap: true })
    const privateBinding = value('private', { target: privateObject })
    const frames = buildScopeFrames(stack(scope('global'), [{ key: 'caller', scopes: [scope('caller-body', [privateBinding])] }, { key: 'callee', scopes: [scope('callee-body')] }]), lens([privateBinding, privateObject]))
    expect(frames[0].layers[1].objects).toEqual([privateObject])
    expect(frames[1].layers.flatMap(layer => [...layer.bindings, ...layer.objects])).toEqual([])
  })
})

describe('scope rectangle layout', () => {
  it('fits deep calls in reading order and keeps frame-local card positions stable on resize', () => {
    const frames = Array.from({ length: 33 }, (_, i) => ({ ...frameWith([value('n')], [], true), key: `f${i}` }))
    const wide = layoutScopeFrames(frames, new Map(), false, { width: 840, height: 540 })
    const tall = layoutScopeFrames(frames, new Map(), false, { width: 350, height: 760 })
    const rows = (layout: typeof wide) => new Set(layout.frames.map(f => f.y + f.rect.y)).size
    expect(rows(wide)).toBeGreaterThan(1)
    expect(rows(tall)).toBeGreaterThan(rows(wide))
    expect(wide.frames[16].tokens).toEqual(tall.frames[16].tokens)
    for (const scene of [wide, tall]) {
      const rectangles = scene.frames.map(frame => ({
        x: frame.x + frame.rect.x,
        y: frame.y + frame.rect.y - scene.headingSpace,
        width: frame.rect.width,
        height: frame.rect.height + scene.headingSpace,
      }))
      for (const [i, rect] of rectangles.entries()) {
        expect(contains({ x: 0, y: 0, width: scene.width, height: scene.height }, rect)).toBe(true)
        for (const previous of rectangles.slice(0, i))
          expect(overlaps(previous, rect)).toBe(false)
      }
    }
  })

  it('wraps many global values without overlaps or unbounded row width', () => {
    const bindings = Array.from({ length: 18 }, (_, i) => value(`b${i}`))
    const objects = Array.from({ length: 100 }, (_, i) => value(`#${i}`, { heap: true }))
    const scene = layoutScopeFrames([frameWith(bindings, objects)])
    const frame = scene.frames[0]
    expect(frame.tokens).toHaveLength(118)
    expect(frame.rect.width).toBeLessThanOrEqual(508)
    for (const token of frame.tokens) {
      expect(contains(frame.rect, box(token, token))).toBe(true)
      for (const other of frame.tokens) {
        if (other.key !== token.key)
          expect(overlaps(box(token, token), box(other, other))).toBe(false)
      }
    }
  })

  it('grows outer bands for tall real object cards and constrains center/corner drags safely', () => {
    const object = value('#large-array', { heap: true })
    const sizes = new Map([[object.loc.key, { width: 210, height: 560 }]])
    const frame = layoutScopeFrames([frameWith([], [object], true)], sizes).frames[0]
    const layer = frame.layers[1]
    const token = frame.tokens[0]
    expect(token.height).toBe(560)
    expect(contains(layer.rect, box(token, token))).toBe(true)
    expect(overlaps(layer.innerRect!, box(token, token))).toBe(false)
    for (const point of [{ x: 0, y: 0 }, { x: 10_000, y: 10_000 }, { x: -10_000, y: -10_000 }, { x: 100, y: 100 }]) {
      const constrained = constrainScopePosition(point, token, layer.rect, layer.innerRect)
      expect(contains(layer.rect, box(constrained, token))).toBe(true)
      expect(overlaps(layer.innerRect!, box(constrained, token))).toBe(false)
    }
  })

  it('keeps existing frame-local token positions stable when a block is entered', () => {
    const binding = value('item')
    const frame = frameWith([binding], [], true)
    const before = layoutScopeFrames([frame]).frames[0]
    frame.layers.push({ key: 'block', label: 'Block', current: true, kind: 'local', bindings: [value('new')], objects: [] })
    const after = layoutScopeFrames([frame]).frames[0]
    const find = (tokens: ScopeToken[]) => tokens.find(token => token.node === binding)!
    expect(find(after.tokens).x).toBe(find(before.tokens).x)
    expect(find(after.tokens).y).toBe(find(before.tokens).y)
    expect(find(after.tokens).key).toBe(find(before.tokens).key)
  })

  it('separates call rectangles and reserves heading space', () => {
    const frames = [frameWith([value('one')], []), { ...frameWith([value('two')], [], true), key: 'other' }]
    const scene = layoutScopeFrames(frames)
    const boxes = scene.frames.map(frame => ({ ...frame.rect, x: frame.x + frame.rect.x, y: frame.y + frame.rect.y }))
    expect(overlaps(boxes[0], boxes[1])).toBe(false)
    expect(boxes.every(rect => rect.y >= 64)).toBe(true)
    for (const rect of boxes)
      expect(contains({ x: 0, y: 0, width: scene.width, height: scene.height }, rect)).toBe(true)
  })
})
