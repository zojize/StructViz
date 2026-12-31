import type { Ref } from 'vue'
import type { useCppInterpreter } from './runtime'
import type { LayoutNode } from './runtime/layout'
import type { Allocation, CppPrimitiveType, PointerType } from './runtime/types'
import type { EdgeHint, GridLayoutHint, Loc, PointerEdge, PointerView, Scalar, ValueNode, ValuesLens } from '~/language-support/contract/values'
import { boundedGridLayout } from '~/composables/vizAnnotations'
import { byteLoc } from '~/language-support/contract/values'
import { formatLoc } from '~/visualization/values'
import { formatType, outsideArray } from './runtime/helpers'
import { fieldNodeToType, layoutToType } from './runtime/layout'
import { NULL_ADDRESS } from './runtime/types'

/** Root-origin metadata mirrored from useDsItems.standaloneItems ordering. */
interface RootDescriptor {
  scope: 'local' | 'caller' | 'heap' | 'global'
  label: string
  varName: string | null
}

/**
 * cppValuesLens — the cpp translator for the values lens (design §3).
 *
 * Absorbs (as COPIES; the originals stay live until Task 4) the enumeration in
 * useDsItems, the layout walk in MemoryManager.describeByte, readScalar +
 * try/catch, useMemoryDecoder's formatting, and the structFieldMeta arrow-JSDoc
 * lookup (surfaced as `hint`). `findAllocation`'s O(n) scan is upgraded to a
 * per-version sorted-base binary search. CppType / LayoutNode never cross the
 * seam.
 *
 * Total functions: nothing throws for dead/OOB/UAF — reads collapse to
 * `undefined` scalar/pointer fields, and dead/unallocated `at` queries return
 * null. Every accessor self-taps the adapter `version` ref (design §2.2) and
 * all memo state is invalidated when it changes.
 */
export function cppValuesLens(
  interp: ReturnType<typeof useCppInterpreter>,
  version: Ref<number>,
): ValuesLens {
  // ---- Per-version memo state (all reset by ensureFresh) ----
  let cacheVersion = -1
  let rootCache = new Map<number, ValueNode>() // by allocation base
  let atCache = new Map<string, ValueNode>() // by loc.key (query address hex)
  let sortedAllocs: Allocation[] | null = null // live allocations, ascending base
  let rootDescriptors: Map<number, RootDescriptor> | null = null
  let rootOrder: number[] = [] // root bases in forest order
  let rootsArray: ValueNode[] | null = null
  let pointersArray: PointerEdge[] | null = null
  let referrersIndex: Map<string, ValueNode[]> | null = null

  function ensureFresh(): void {
    if (cacheVersion === version.value)
      return
    cacheVersion = version.value
    rootCache = new Map()
    atCache = new Map()
    sortedAllocs = null
    rootDescriptors = null
    rootOrder = []
    rootsArray = null
    pointersArray = null
    referrersIndex = null
  }

  // ---- Allocation containment (sorted-base binary search, live only) ----

  function liveAllocs(): Allocation[] {
    if (sortedAllocs)
      return sortedAllocs
    const arr: Allocation[] = []
    for (const a of interp.context.memory.space.allocations.values()) {
      if (!a.dead)
        arr.push(a)
    }
    arr.sort((a, b) => a.base - b.base)
    sortedAllocs = arr
    return arr
  }

  /** Innermost live allocation whose byte span contains `addr`, else null. */
  function findAllocContaining(addr: number): Allocation | null {
    const arr = liveAllocs()
    let lo = 0
    let hi = arr.length - 1
    let best = -1
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      if (arr[mid].base <= addr) {
        best = mid
        lo = mid + 1
      }
      else {
        hi = mid - 1
      }
    }
    if (best < 0)
      return null
    const a = arr[best]
    return addr < a.base + a.size ? a : null
  }

  // ---- Root enumeration (semantics copied from useDsItems.standaloneItems) ----

  /** Interior addresses of struct/array allocations — excluded as roots. */
  function computeSubCells(): Set<number> {
    const sub = new Set<number>()
    for (const a of interp.context.memory.space.allocations.values()) {
      if (a.dead)
        continue
      if (a.layout.kind === 'struct' || a.layout.kind === 'array') {
        for (let i = 1; i < a.size; i++)
          sub.add(a.base + i)
      }
    }
    return sub
  }

  function ensureRootIndex(): void {
    if (rootDescriptors)
      return
    const descriptors = new Map<number, RootDescriptor>()
    const order: number[] = []
    const subCells = computeSubCells()
    const seen = new Set<number>()

    function consider(label: string, varName: string | null, address: number, scope: RootDescriptor['scope']): void {
      const alloc = interp.context.memory.findAllocation(address)
      if (!alloc || alloc.dead || seen.has(address))
        return
      if (subCells.has(address))
        return
      seen.add(address)
      descriptors.set(address, { scope, label, varName })
      order.push(address)
    }

    // envStack innermost-first → local (varName = declared name)
    for (let i = interp.context.envStack.length - 1; i >= 0; i--) {
      const env = interp.context.envStack[i]
      for (const [name, entry] of Object.entries(env))
        consider(name, name, entry.address, 'local')
    }
    // callStack frames innermost-first → caller (dimmed)
    for (let ci = interp.context.callStack.length - 1; ci >= 0; ci--) {
      const savedEnvs = interp.context.callStack[ci].env
      for (let i = savedEnvs.length - 1; i >= 0; i--) {
        const env = savedEnvs[i]
        for (const [name, entry] of Object.entries(env))
          consider(name, name, entry.address, 'caller')
      }
    }
    // file-scope globals → global (varName = declared name). Ordered AFTER
    // caller frames and BEFORE heap so the DS/allocation views show a stable
    // locals → callers → globals → heap forest (mirrors AllocationMap's
    // envStack → callStack → globalEnv stack-column ordering).
    for (const [name, entry] of Object.entries(interp.context.globalEnv))
      consider(name, name, entry.address, 'global')
    // live heap allocations ascending base → heap (label = type label, anonymous)
    const heap = [...interp.context.memory.space.allocations.values()]
      .filter(a => !a.dead && a.region === 'heap')
      .sort((a, b) => a.base - b.base)
    for (const alloc of heap)
      consider(formatType(layoutToType(alloc)), null, alloc.base, 'heap')

    // Literals have addresses and source ranges, but no variable names. Add
    // their cards below only when a live pointer actually refers to them.
    for (const { base, node } of interp.context.stringLiterals.values()) {
      const label = node.type === 'string_literal' && node.endIndex - node.startIndex <= 24 ? node.text : 'String literal'
      descriptors.set(base, { scope: 'global', label, varName: null })
    }
    rootDescriptors = descriptors
    rootOrder = order
  }

  function scopeForRegion(region: Allocation['region']): ValueNode['scope'] {
    if (region === 'heap')
      return 'heap'
    if (region === 'global')
      return 'global'
    return 'local'
  }

  // ---- Node construction ----

  function kindOfLayout(ln: LayoutNode): ValueNode['kind'] {
    if (ln.kind === 'struct')
      return 'struct'
    if (ln.kind === 'array')
      return 'array'
    const t = ln.type
    if (typeof t === 'object')
      return 'pointer'
    if (t === 'float' || t === 'double')
      return 'float'
    if (t === 'char')
      return 'char'
    if (t === 'bool')
      return 'bool'
    return 'int'
  }

  /** Child count without materializing children (fields + padding gaps). */
  function arityOfLayout(ln: LayoutNode): number {
    if (ln.kind === 'array')
      return ln.length
    if (ln.kind === 'struct') {
      let count = 0
      let cursor = 0
      for (const f of ln.fields) {
        if (f.offset > cursor)
          count++ // gap padding
        count++ // the field itself
        cursor = f.offset + f.node.size
      }
      if (cursor < ln.size)
        count++ // tail padding
      return count
    }
    return 0
  }

  // C++ char values are signed bytes. Keep NUL, control bytes and UTF-8
  // fragments visible rather than inserting them as characters in the DOM.
  const charEscapes: Record<number, string> = { 0: '\\0', 9: '\\t', 10: '\\n', 13: '\\r', 39: '\\\'', 92: '\\\\' }

  function displayChar(value: number) {
    const byte = value & 0xFF
    const text = charEscapes[byte] ?? (byte >= 32 && byte < 127 ? String.fromCharCode(byte) : `\\x${byte.toString(16).padStart(2, '0')}`)
    return `'${text}' (${value})`
  }

  function formatPrimitive(v: number | boolean, t: CppPrimitiveType): string {
    if (t === 'bool')
      return v ? 'true' : 'false'
    if (t === 'char')
      return displayChar(v as number)
    if (t === 'float' || t === 'double')
      return (v as number).toFixed(4)
    return String(v)
  }

  function toScalar(t: CppPrimitiveType, v: number | boolean): Scalar {
    if (t === 'bool')
      return { tag: 'bool', value: v as boolean }
    if (t === 'char')
      return { tag: 'char', value: v as number }
    if (t === 'float' || t === 'double')
      return { tag: 'float', value: v as number }
    return { tag: 'int', value: v as number }
  }

  function resolveScalar(address: number, t: CppPrimitiveType): { scalar: Scalar, display: string } | null {
    try {
      const v = interp.context.memory.readScalar(address, t)
      return { scalar: toScalar(t, v), display: formatPrimitive(v, t) }
    }
    catch {
      return null
    }
  }

  /**
   * targetRoot resolves LAZILY (memoized on first property access) instead
   * of eagerly here. Eager resolution recursed unboundedly on a cycle made
   * entirely of scalar-pointer allocations: rootNode(A) only writes
   * rootCache AFTER buildNode(A) returns, but buildNode(A) used to call
   * rootNode(B) synchronously as part of building A's OWN pointer field —
   * before A was cached. If B pointed back at A, buildNode(B) would call
   * rootNode(A) while A's cache entry still didn't exist, and so on with no
   * base case. (Struct/array roots never hit this: their pointer FIELDS
   * resolve lazily via children(), which always runs after the enclosing
   * root has already returned from rootNode and is therefore cached.)
   * Deferring resolution to first access guarantees the owning node has
   * already been returned from its own rootNode call — and is therefore
   * cached — by the time anything asks for targetRoot, so walking a cycle
   * always closes the second time it visits a given allocation.
   */
  function resolvePointer(address: number, ptrType: PointerType): { view: PointerView, display: string } | null {
    let pointer
    try {
      pointer = interp.context.memory.readPointer(address, ptrType)
    }
    catch {
      return null
    }
    const raw = pointer.address
    const isNull = raw === NULL_ADDRESS
    // An end pointer has a numeric value, but no cell to navigate to.
    const loc = byteLoc(raw)
    const target: Loc = outsideArray(pointer) ? { key: formatLoc(loc), address: null } : loc

    let targetRootResolved = false
    let targetRootValue: ValueNode | null = null
    const view: PointerView = {
      target,
      raw,
      isNull,
      get targetRoot() {
        if (!targetRootResolved) {
          targetRootResolved = true
          if (!isNull && target.address !== null) {
            const targetAlloc = findAllocContaining(raw)
            if (targetAlloc)
              targetRootValue = rootNode(targetAlloc)
          }
        }
        return targetRootValue
      },
    }
    return { view, display: isNull ? 'NULL' : `0x${raw.toString(16)}` }
  }

  function hintFor(structName: string, fieldName: string): EdgeHint | undefined {
    const meta = interp.context.structFieldMeta[structName]?.[fieldName]
    if (!meta)
      return undefined
    const hint: EdgeHint = { direction: meta.direction }
    if (meta.color !== undefined)
      hint.color = meta.color
    if (meta.style !== undefined)
      hint.style = meta.style
    if (meta.fallbackStyle !== undefined)
      hint.fallbackStyle = meta.fallbackStyle
    return hint
  }

  function paddingNode(alloc: Allocation, address: number, size: number, path: readonly (string | number)[], root: ValueNode): ValueNode {
    return {
      loc: byteLoc(address),
      label: 'padding',
      typeLabel: '',
      kind: 'padding',
      size,
      live: !alloc.dead,
      display: '',
      path,
      get root() { return root },
      arity: 0,
      children: () => [],
      * descendants() {},
    }
  }

  /**
   * Build a ValueNode. `rootRef === null` marks the node as its own root (and
   * carries scope/varName); otherwise the node is contained and inherits root.
   * `hint` is stored only on pointer nodes but is also propagated to array
   * elements (array-of-pointers) via the children closure.
   */
  function buildNode(
    alloc: Allocation,
    address: number,
    ln: LayoutNode,
    path: readonly (string | number)[],
    label: string,
    rootRef: ValueNode | null,
    hint: EdgeHint | undefined,
    scope?: ValueNode['scope'],
    varName?: string | null,
    layout?: GridLayoutHint,
  ): ValueNode {
    const kind = kindOfLayout(ln)
    const typeLabel = (alloc.readOnly && !rootRef ? 'const ' : '') + formatType(fieldNodeToType(ln))
    const arity = arityOfLayout(ln)

    let scalar: Scalar | undefined
    let pointer: PointerView | undefined
    let display = ''
    if (ln.kind === 'scalar' && typeof ln.type === 'object' && ln.type.type === 'pointer') {
      const resolved = resolvePointer(address, ln.type)
      if (resolved) {
        pointer = resolved.view
        display = resolved.display
      }
    }
    else if (ln.kind === 'scalar' && typeof ln.type === 'string') {
      const resolved = resolveScalar(address, ln.type)
      if (resolved) {
        scalar = resolved.scalar
        display = resolved.display
      }
    }

    let cachedChildren: readonly ValueNode[] | undefined

    const node: ValueNode = {
      loc: byteLoc(address),
      label,
      typeLabel,
      kind,
      displayHint: rootRef === null && ln.kind === 'struct' ? interp.context.structMeta[typeLabel] : undefined,
      size: ln.size,
      scope: rootRef === null ? scope : undefined,
      varName: rootRef === null ? (varName ?? null) : undefined,
      live: !alloc.dead,
      scalar,
      pointer,
      hint: kind === 'pointer' ? hint : undefined,
      // Layout hints ride only on array roots; a hint on any other carrier is
      // silently dropped (annotations are hints, never errors).
      layout: kind === 'array' ? boundedGridLayout(layout, arity) : undefined,
      display,
      path,
      arity,
      get root() { return rootRef ?? node },
      children() {
        if (cachedChildren)
          return cachedChildren
        cachedChildren = buildChildren(alloc, address, ln, path, node.root, hint)
        return cachedChildren
      },
      * descendants(): Generator<ValueNode> {
        for (const child of node.children()) {
          yield child
          yield* child.descendants()
        }
      },
    }
    return node
  }

  /**
   * Direct children: struct fields (declaration order, padding interleaved) or
   *  array elements (ascending). `hint` is the enclosing pointer hint used to
   *  propagate array-of-pointer element hints.
   */
  function buildChildren(
    alloc: Allocation,
    address: number,
    ln: LayoutNode,
    path: readonly (string | number)[],
    root: ValueNode,
    hint: EdgeHint | undefined,
  ): readonly ValueNode[] {
    if (ln.kind === 'array') {
      const out: ValueNode[] = []
      for (let i = 0; i < ln.length; i++) {
        out.push(buildNode(
          alloc,
          address + i * ln.stride,
          ln.element,
          [...path, i],
          `[${i}]`,
          root,
          hint, // array-of-pointers: elements inherit the field's hint
        ))
      }
      return out
    }
    if (ln.kind === 'struct') {
      const out: ValueNode[] = []
      let cursor = 0
      for (const f of ln.fields) {
        if (f.offset > cursor)
          out.push(paddingNode(alloc, address + cursor, f.offset - cursor, path, root))
        out.push(buildNode(
          alloc,
          address + f.offset,
          f.node,
          [...path, f.name],
          f.name,
          root,
          hintFor(ln.structName, f.name),
        ))
        cursor = f.offset + f.node.size
      }
      if (cursor < ln.size)
        out.push(paddingNode(alloc, address + cursor, ln.size - cursor, path, root))
      return out
    }
    return []
  }

  function rootNode(alloc: Allocation): ValueNode {
    const existing = rootCache.get(alloc.base)
    if (existing)
      return existing
    ensureRootIndex()
    const desc = rootDescriptors!.get(alloc.base)
    const label = desc?.label ?? formatType(layoutToType(alloc))
    const scope = desc?.scope ?? scopeForRegion(alloc.region)
    const varName = desc ? desc.varName : null
    // Named roots pick up any `@viz-layout` hint recorded for that variable;
    // buildNode gates the attachment on the root actually being an array.
    const layout = varName != null ? interp.context.varLayoutMeta[varName] : undefined
    const node = buildNode(alloc, alloc.base, alloc.layout, [], label, null, undefined, scope, varName, layout)
    rootCache.set(alloc.base, node)
    return node
  }

  // ---- Internal accessors (delegated to by the public lens) ----

  function getRoots(): ValueNode[] {
    if (rootsArray)
      return rootsArray
    ensureRootIndex()
    const out: ValueNode[] = []
    for (const base of rootOrder) {
      const alloc = interp.context.memory.findAllocation(base)
      if (alloc && !alloc.dead)
        out.push(rootNode(alloc))
    }
    if (interp.context.stringLiterals.size) {
      const literals = new Set<ValueNode>()
      for (const { from } of getPointers(out)) {
        const target = from.pointer?.targetRoot
        if (target?.scope === 'global' && target.varName === null)
          literals.add(target)
      }
      out.push(...literals)
    }
    rootsArray = out
    return out
  }

  function resolveAt(addr: number): ValueNode | null {
    const alloc = findAllocContaining(addr)
    if (!alloc)
      return null
    let node = rootNode(alloc)
    for (;;) {
      const children = node.children()
      if (children.length === 0)
        return node
      const next = children.find(c => c.loc.address != null && addr >= c.loc.address && addr < c.loc.address + c.size)
      if (!next)
        return node
      node = next
    }
  }

  function getPointers(roots: readonly ValueNode[]): PointerEdge[] {
    if (pointersArray)
      return pointersArray
    const edges: PointerEdge[] = []
    const consider = (n: ValueNode): void => {
      const p = n.pointer
      // End pointers have no target cell. Freed objects still have a byte
      // location, so their dangling edges remain visible.
      if (n.kind === 'pointer' && p && !p.isNull && p.target.address !== null)
        edges.push({ from: n, to: p.target, dangling: p.targetRoot === null })
    }
    for (const root of roots) {
      consider(root)
      for (const d of root.descendants())
        consider(d)
    }
    pointersArray = edges
    return edges
  }

  function getReferrers(): Map<string, ValueNode[]> {
    if (referrersIndex)
      return referrersIndex
    const map = new Map<string, ValueNode[]>()
    for (const edge of getPointers(getRoots())) {
      const tr = edge.from.pointer?.targetRoot
      if (!tr)
        continue
      const arr = map.get(tr.loc.key)
      if (arr)
        arr.push(edge.from)
      else
        map.set(tr.loc.key, [edge.from])
    }
    referrersIndex = map
    return map
  }

  function toAddress(where: Loc | number): number | null {
    const addr = typeof where === 'number' ? where : where.address
    return Number.isFinite(addr) ? addr : null
  }

  return {
    roots() {
      void version.value
      ensureFresh()
      return getRoots()
    },
    at(where) {
      void version.value
      ensureFresh()
      const addr = toAddress(where)
      if (addr === null)
        return null
      const key = addr.toString(16)
      const cached = atCache.get(key)
      if (cached)
        return cached
      const result = resolveAt(addr)
      if (result)
        atCache.set(key, result)
      return result
    },
    pointers() {
      void version.value
      ensureFresh()
      return getPointers(getRoots())
    },
    referrersOf(where) {
      void version.value
      ensureFresh()
      const addr = toAddress(where)
      if (addr === null)
        return []
      const target = resolveAt(addr)
      if (!target)
        return []
      return getReferrers().get(target.root.loc.key) ?? []
    },
  }
}
