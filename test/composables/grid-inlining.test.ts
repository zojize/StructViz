// Unit tests for the pure grid-inlining policy (Task 8). computeGridInlining is
// the VIEW-side decision of which single-referrer root cards get swallowed into
// a grid card and rendered inline. It is deliberately mount-free: fed hand-built
// ValueNode fixtures + a referrerCount oracle, it returns the two lookup shapes
// DataStructureView needs (which roots to suppress; which pointer leaves render
// their target inline). Cases mirror the brief's a–h matrix.
import type { GridLayoutHint, Loc, PointerView, ValueNode } from '~/language-support/contract/values'
import { describe, expect, it } from 'vitest'
import { computeGridInlining } from '~/composables/gridInlining'

// ---- Fixture builders (plain objects satisfying the ValueNode interface) ----

function loc(key: string): Loc {
  return { key, address: null }
}

interface NodeOpts {
  children?: ValueNode[]
  layout?: GridLayoutHint
  pointer?: PointerView
}

/**
 * Build a minimal ValueNode. computeGridInlining reads only kind, loc.key,
 * layout, pointer, children() and descendants(); the rest are interface
 * padding. `root` self-refs (never read, but the interface wants it).
 */
function make(kind: ValueNode['kind'], key: string, opts: NodeOpts = {}): ValueNode {
  const kids = opts.children ?? []
  const node = {
    loc: loc(key),
    label: key,
    typeLabel: '',
    kind,
    size: 0,
    live: true,
    display: '',
    path: [],
    arity: kids.length,
    layout: opts.layout,
    pointer: opts.pointer,
    children: () => kids,
    * descendants(): Generator<ValueNode> {
      for (const c of kids) {
        yield c
        yield* c.descendants()
      }
    },
  } as unknown as ValueNode
  ;(node as unknown as { root: ValueNode }).root = node
  return node
}

function scalar(key: string): ValueNode {
  return make('int', key)
}

function arr(key: string, children: ValueNode[], layout?: GridLayoutHint): ValueNode {
  return make('array', key, { children, layout })
}

function struct(key: string, children: ValueNode[]): ValueNode {
  return make('struct', key, { children })
}

/** A ref pointer leaf targeting `target`'s root card. */
function ptr(key: string, target: ValueNode): ValueNode {
  return make('pointer', key, {
    pointer: { target: target.loc, targetRoot: target, raw: null, isNull: false },
  })
}

/** A null pointer leaf (JS `null` / cpp NULL). */
function nullPtr(key: string): ValueNode {
  return make('pointer', key, {
    pointer: { target: loc('null'), targetRoot: null, raw: null, isNull: true },
  })
}

const GRID: GridLayoutHint = { kind: 'grid' }

/** referrerCount oracle: 1 everywhere unless overridden by key. */
function refs(overrides: Record<string, number> = {}): (t: ValueNode) => number {
  return t => overrides[t.loc.key] ?? 1
}

describe('computeGridInlining', () => {
  it('(a) js nested grid [[1,2],[3,4]] inlines both row roots', () => {
    const inner0 = arr('#1', [scalar('#1[0]'), scalar('#1[1]')])
    const inner1 = arr('#2', [scalar('#2[0]'), scalar('#2[1]')])
    const grid = arr('#0', [ptr('#0[0]', inner0), ptr('#0[1]', inner1)], GRID)

    const { inlinedRootKeys, inlineTargets } = computeGridInlining([grid, inner0, inner1], refs())

    expect(inlineTargets.get('#0[0]')).toBe(inner0)
    expect(inlineTargets.get('#0[1]')).toBe(inner1)
    expect(inlineTargets.size).toBe(2)
    expect(inlinedRootKeys).toEqual(new Set(['#1', '#2']))
  })

  it('(b) aliased row (referrerCount 2) is excluded; the other still inlines', () => {
    const inner0 = arr('#1', [scalar('#1[0]')])
    const inner1 = arr('#2', [scalar('#2[0]')])
    const grid = arr('#0', [ptr('#0[0]', inner0), ptr('#0[1]', inner1)], GRID)

    const { inlinedRootKeys, inlineTargets } = computeGridInlining(
      [grid, inner0, inner1],
      refs({ '#1': 2 }),
    )

    expect(inlineTargets.has('#0[0]')).toBe(false)
    expect(inlineTargets.get('#0[1]')).toBe(inner1)
    expect(inlinedRootKeys).toEqual(new Set(['#2']))
  })

  it('(c) row holding an outward ref to a shared object is not inlined', () => {
    const shared = struct('#9', [scalar('#9.x')]) // referrerCount 2 → ineligible
    const inner0 = arr('#1', [ptr('#1[0]', shared)]) // row0 has a bad cell
    const inner1 = arr('#2', [scalar('#2[0]')]) // row1 is clean
    const grid = arr('#0', [ptr('#0[0]', inner0), ptr('#0[1]', inner1)], GRID)

    const { inlinedRootKeys, inlineTargets } = computeGridInlining(
      [grid, inner0, inner1, shared],
      refs({ '#9': 2 }),
    )

    expect(inlineTargets.has('#0[0]')).toBe(false)
    expect(inlinedRootKeys.has('#1')).toBe(false)
    expect(inlinedRootKeys.has('#9')).toBe(false)
    expect(inlineTargets.get('#0[1]')).toBe(inner1)
  })

  it('(d) depth-2 board: rows inlined AND scalar-only object cells inlined', () => {
    const objA = struct('#3', [scalar('#3.r'), nullPtr('#3.next')])
    const objB = struct('#4', [scalar('#4.r')])
    const row0 = arr('#1', [ptr('#1[0]', objA), ptr('#1[1]', objB)])
    const grid = arr('#0', [ptr('#0[0]', row0)], GRID)

    const { inlinedRootKeys, inlineTargets } = computeGridInlining(
      [grid, row0, objA, objB],
      refs(),
    )

    expect(inlineTargets.get('#0[0]')).toBe(row0)
    expect(inlineTargets.get('#1[0]')).toBe(objA)
    expect(inlineTargets.get('#1[1]')).toBe(objB)
    expect(inlinedRootKeys).toEqual(new Set(['#1', '#3', '#4']))
  })

  it('(d2) depth limit 2: a cell that itself holds an outward ref voids its row', () => {
    const deep = struct('#8', [scalar('#8.v')])
    const objA = struct('#3', [ptr('#3.link', deep)]) // cell has an outward edge
    const row0 = arr('#1', [ptr('#1[0]', objA)])
    const grid = arr('#0', [ptr('#0[0]', row0)], GRID)

    const { inlinedRootKeys, inlineTargets } = computeGridInlining(
      [grid, row0, objA, deep],
      refs(),
    )

    // objA is a depth-2 cell; its own ref would be depth 3 (> limit), so the
    // cell is ineligible, which voids the whole row.
    expect(inlineTargets.size).toBe(0)
    expect(inlinedRootKeys.size).toBe(0)
  })

  it('(e) cpp containment grid (array children, no pointers) → no-op, no crash', () => {
    const row0 = arr('r0', [scalar('c00'), scalar('c01')])
    const row1 = arr('r1', [scalar('c10'), scalar('c11')])
    const grid = arr('g', [row0, row1], GRID)

    const { inlinedRootKeys, inlineTargets } = computeGridInlining([grid], refs())

    expect(inlineTargets.size).toBe(0)
    expect(inlinedRootKeys.size).toBe(0)
  })

  it('(f) array root without a layout hint → empty result', () => {
    const inner = arr('#1', [scalar('#1[0]')])
    const grid = arr('#0', [ptr('#0[0]', inner)]) // no layout

    const { inlinedRootKeys, inlineTargets } = computeGridInlining([grid, inner], refs())

    expect(inlineTargets.size).toBe(0)
    expect(inlinedRootKeys.size).toBe(0)
  })

  it('(g) null-pointer elements are ignored', () => {
    const grid = arr('#0', [nullPtr('#0[0]'), nullPtr('#0[1]')], GRID)

    const { inlinedRootKeys, inlineTargets } = computeGridInlining([grid], refs())

    expect(inlineTargets.size).toBe(0)
    expect(inlinedRootKeys.size).toBe(0)
  })

  it('(h) 200-inline cap: 201 eligible cells → only 200 inlined', () => {
    const targets: ValueNode[] = []
    const elems: ValueNode[] = []
    for (let i = 0; i < 201; i++) {
      const t = arr(`#t${i}`, [scalar(`#t${i}[0]`)])
      targets.push(t)
      elems.push(ptr(`#0[${i}]`, t))
    }
    const grid = arr('#0', elems, GRID)

    const { inlinedRootKeys, inlineTargets } = computeGridInlining([grid, ...targets], refs())

    expect(inlineTargets.size).toBe(200)
    expect(inlinedRootKeys.size).toBe(200)
  })

  it('(flat) a cols grid inlines pointer-free targets, not ones needing depth-2', () => {
    // A flat (`cols`) grid renders each element as one cell via a single pass,
    // so it may inline a scalar-only target (depth 1) but must NOT inline one
    // whose cells would themselves need inlining (depth 2) — that would suppress
    // a card with no inline home.
    const scalarObj = struct('#1', [scalar('#1.x')])
    const inner = struct('#3', [scalar('#3.y')])
    const objWithRef = struct('#2', [ptr('#2.next', inner)])
    const grid = arr(
      '#0',
      [ptr('#0[0]', scalarObj), ptr('#0[1]', objWithRef)],
      { kind: 'grid', cols: 2 },
    )

    const { inlinedRootKeys, inlineTargets } = computeGridInlining(
      [grid, scalarObj, objWithRef, inner],
      refs(),
    )

    expect(inlineTargets.get('#0[0]')).toBe(scalarObj)
    expect(inlineTargets.has('#0[1]')).toBe(false)
    expect(inlinedRootKeys).toEqual(new Set(['#1']))
  })

  it('(grid-in-grid) a target carrying its own layout hint is not inlined', () => {
    const nestedGrid = arr('#1', [scalar('#1[0]')], GRID)
    const grid = arr('#0', [ptr('#0[0]', nestedGrid)], GRID)

    const { inlinedRootKeys, inlineTargets } = computeGridInlining([grid, nestedGrid], refs())

    expect(inlineTargets.size).toBe(0)
    expect(inlinedRootKeys.size).toBe(0)
  })
})
