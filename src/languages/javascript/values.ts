import type { Ref } from 'vue'
import type { JsBinding, JsContext, JsHeapObject, JsValue } from './runtime'
import type { EdgeHint, Loc, PointerEdge, PointerView, Scalar, ValueNode, ValueScope, ValueScopeStack, ValuesLens } from '~/language-support/contract/values'
import { arrayIndex, arrayIndices, arrayLength, getProp } from './runtime/heap'
import { bindingLoc, heapLoc, isJsUndefined, isRef } from './runtime/types'

// A flat grid can only place indexed slots. Fall back to the labelled list
// for named properties and sparse spans that would create a huge CSS grid.
function arrayLayout(obj: JsHeapObject) {
  const { layout } = obj
  if (layout?.cols) {
    const maxRows = Math.max(200, obj.props.size - 1)
    for (const key of obj.props.keys()) {
      if (key === 'length')
        continue
      const index = arrayIndex(key)
      if (index === null || index >= maxRows * layout.cols)
        return undefined
    }
  }
  return layout
}

/**
 * jsValuesLens — the JavaScript translator for the values lens (design §3, §3.1).
 *
 * The addressless mirror of cppValuesLens: every `Loc.address` is null, every
 * `size` is 0, and identity is a synthetic key rather than a byte address. The
 * heap is an identity-keyed object graph (not a byte arena), so the structural
 * story differs from cpp in one load-bearing way: a JS object/array is its OWN
 * heap allocation, and a binding/property that holds it holds a REFERENCE, not
 * the object inline. So — mirroring how cpp shows a stack pointer AND the heap
 * node it points at — every reachable heap object is its own root card, and a
 * ref-holding binding/property is a `kind: 'pointer'` node with a `PointerView`
 * whose `targetRoot` is that heap card. Containment-not-indirection therefore
 * falls out for free: a heap object's children are its property leaves, and a
 * property that refs another object is a pointer EDGE to that object's separate
 * card — never a child. Linked lists stay finite by construction.
 *
 * Loc key schemes (design §3.1 / plan header):
 *  - heap object/array : `#<id>`                (JsLoc via heapLoc)
 *  - current-scope binding : `f<frameId>:<name>` (JsLoc via bindingLoc; global frame id 0)
 *  - object property : `#<id>.<prop>`
 *  - array element   : `#<id>[<i>]`
 *
 * Node kind from value (bindings + properties, which are leaves):
 *  - ref            → 'pointer' (PointerView{target:#id, targetRoot:<heap card>, raw:null, isNull:false})
 *  - null           → 'pointer' (PointerView{isNull:true, raw:null, target:{key:'null'}, targetRoot:null}),
 *                     display 'null'. DECISION (design §3, brief): JS `null` mirrors
 *                     cpp's NULL — a null-pointer leaf, NOT a new kind. The `undefined`
 *                     kind exists in the union; `null` reuses `pointer` so the arrow
 *                     glue / referenced-by machinery treats a null slot uniformly with
 *                     a real ref that happens to point nowhere.
 *  - undefined      → 'undefined',  display 'undefined'
 *  - number         → 'int' when integer else 'float', display String(v)
 *  - string         → 'string',     display quoted ('hi')
 *  - boolean        → 'bool',       display 'true'/'false'
 *
 * Heap object root: kind 'struct' (object) / 'array' (array); label 'Object' /
 *  'Array[n]'. Arity counts stored entries. A sparse array's label reports
 *  its logical length without allocating children for the gaps.
 *
 * Totality: nothing throws. `at(number)` → null (JS has no addresses); a stale
 *  `#id` (object was GC-collected → removed from the heap) → null; a malformed
 *  key → null. No `live: false` nodes ever exist — a collected object is REMOVED
 *  from the heap, so it simply stops being a root and stops resolving.
 *
 * Reactivity + memo: every accessor self-taps `version` (design §2.2) and all
 *  per-version derived state (roots, at-cache, pointers, referrers index, and
 *  the node identities themselves) is rebuilt when the version bumps.
 */
export function jsValuesLens(context: () => JsContext, version: Ref<number>): ValuesLens {
  // The sentinel target for a `null` slot: an addressless, node-less Loc. No
  // root ever carries key 'null', so at('null')/arrows resolve to nothing —
  // exactly the cpp NULL-target behavior.
  const NULL_LOC: Loc = { key: 'null', address: null }

  // ---- Per-version memo state (all reset by ensureFresh) ----
  let cacheVersion = -1
  let rootsArray: ValueNode[] | null = null
  let scopeGroups: ValueScope[] = []
  let scopeStack: ValueScopeStack | null = null
  let rootByKey = new Map<string, ValueNode>() // roots (bindings + heap) by loc.key
  let heapRootById = new Map<number, ValueNode>() // heap roots by object id (targetRoot lookup)
  let atCache = new Map<string, ValueNode | null>() // resolved at() queries by key (null cached)
  let pointersArray: PointerEdge[] | null = null
  let referrersIndex: Map<string, ValueNode[]> | null = null

  function ensureFresh(): void {
    if (cacheVersion === version.value)
      return
    cacheVersion = version.value
    rootsArray = null
    scopeGroups = []
    scopeStack = null
    rootByKey = new Map()
    heapRootById = new Map()
    atCache = new Map()
    pointersArray = null
    referrersIndex = null
  }

  // ---- Value → node-field mapping (leaves: bindings + properties) ----

  function kindOfValue(v: JsValue): ValueNode['kind'] {
    if (v === null)
      return 'pointer' // JS null → null-pointer leaf (design decision)
    if (isJsUndefined(v))
      return 'undefined'
    if (isRef(v))
      return 'pointer'
    switch (typeof v) {
      case 'number':
        return Number.isInteger(v) ? 'int' : 'float'
      case 'string':
        return 'string'
      case 'boolean':
        return 'bool'
    }
    return 'undefined' // unreachable — JsValue is exhausted above
  }

  /** Runtime type-ish label (JS is dynamically typed — this is `typeof`-flavored). */
  function typeLabelOf(v: JsValue): string {
    if (v === null)
      return 'null'
    if (isJsUndefined(v))
      return 'undefined'
    if (isRef(v)) {
      const object = context().heap.get(v.ref)
      return object?.className ?? (object?.kind === 'array' ? 'Array' : 'Object')
    }
    return typeof v // 'number' | 'string' | 'boolean'
  }

  function scalarOf(v: JsValue): Scalar | undefined {
    if (isJsUndefined(v))
      return { tag: 'undefined' }
    switch (typeof v) {
      case 'number':
        return Number.isInteger(v) ? { tag: 'int', value: v } : { tag: 'float', value: v }
      case 'string':
        return { tag: 'string', value: v }
      case 'boolean':
        return { tag: 'bool', value: v }
    }
    return undefined // null + refs are pointers, not scalars
  }

  function displayOf(v: JsValue): string {
    if (v === null)
      return 'null'
    if (isJsUndefined(v))
      return 'undefined'
    if (isRef(v))
      return `#${v.ref}` // identity handle — matches console.log's ref rendering
    if (typeof v === 'string')
      return `'${v}'` // quoted (design/brief: string display quoted)
    return String(v) // number, boolean
  }

  function pointerViewOf(v: JsValue): PointerView | undefined {
    if (v === null) {
      // Mirrors cpp NULL: isNull with a node-less target so the arrow glue and
      // referenced-by index uniformly skip it.
      return { target: NULL_LOC, targetRoot: null, raw: null, isNull: true }
    }
    if (isRef(v)) {
      const id = v.ref
      return {
        target: heapLoc(id),
        raw: null, // object refs have no raw pointer word
        isNull: false,
        // Lazy: heapRootById is fully populated by ensureRootIndex before any
        // getter fires, so this is a plain lookup with no cycle-recursion risk
        // (every heap object is already its own root — unlike cpp, where a
        // scalar-pointer cycle forced the lazy-resolution guard).
        get targetRoot() {
          return heapRootById.get(id) ?? null
        },
      }
    }
    return undefined
  }

  // ---- Loc minting for contained property/element nodes ----

  function propLoc(id: number, prop: string): Loc {
    return { key: `#${id}.${prop}`, address: null }
  }
  function elemLoc(id: number, i: number): Loc {
    return { key: `#${id}[${i}]`, address: null }
  }

  // ---- Node construction ----

  /**
   * Build a leaf node for a binding value or an object/array property value.
   * `rootRef === null` marks the node as its own root (carries scope/varName);
   * otherwise it is contained and inherits the enclosing heap root.
   */
  function buildLeaf(
    loc: Loc,
    label: string,
    v: JsValue,
    path: readonly (string | number)[],
    rootRef: ValueNode | null,
    scope?: ValueNode['scope'],
    varName?: string | null,
    hint?: EdgeHint,
  ): ValueNode {
    const node: ValueNode = {
      loc,
      label,
      typeLabel: typeLabelOf(v),
      kind: kindOfValue(v),
      size: 0,
      scope: rootRef === null ? scope : undefined,
      varName: rootRef === null ? (varName ?? null) : undefined,
      live: true,
      scalar: scalarOf(v),
      pointer: pointerViewOf(v),
      display: displayOf(v),
      path,
      // Producer-optional arrow hint (pointer leaves only; see hintFor).
      ...(hint ? { hint } : {}),
      get root() { return rootRef ?? node },
      arity: 0,
      children: () => [],
      * descendants() {},
    }
    return node
  }

  /**
   * Translate a property's stamped `ArrowFieldMeta` (author `@arrow-*` JSDoc,
   * captured at object creation) into an `EdgeHint` for the pointer leaf —
   * mirroring cppValues' `hintFor`. Only pointer-kind properties (a ref or a
   * null slot) carry a hint; a scalar property, or one from an un-annotated
   * literal, gets none. Array elements have no field name, so never hint.
   */
  function hintFor(obj: JsHeapObject, key: string, v: JsValue): EdgeHint | undefined {
    if (kindOfValue(v) !== 'pointer')
      return undefined
    const meta = obj.fieldHints?.get(key)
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

  /** Build (and memoize) a heap object/array as a root card. */
  function buildHeapNode(obj: JsHeapObject): ValueNode {
    const existing = heapRootById.get(obj.id)
    if (existing)
      return existing

    const isArray = obj.kind === 'array'
    const count = isArray ? arrayLength(obj) : obj.props.size
    const layout = isArray && arrayLayout(obj)
    let cachedChildren: readonly ValueNode[] | undefined

    const node: ValueNode = {
      loc: heapLoc(obj.id),
      label: isArray ? `Array[${count}]` : obj.className ?? 'Object',
      typeLabel: isArray ? 'Array' : obj.className ?? 'Object',
      displayHint: isArray ? undefined : { container: obj.className ? 'instance' : 'mapping' },
      kind: isArray ? 'array' : 'struct',
      size: 0,
      scope: 'heap',
      varName: null,
      live: true,
      // Grid layout hint rides only on array roots (stamped at declaration onto
      // the heap object; see evaluate.ts's lexical_declaration case).
      ...(layout ? { layout } : {}),
      display: '', // aggregates have no scalar text
      path: [],
      get root() { return node },
      arity: isArray ? obj.props.size - 1 : count,
      children() {
        if (cachedChildren)
          return cachedChildren
        cachedChildren = buildHeapChildren(obj, node)
        return cachedChildren
      },
      * descendants(): Generator<ValueNode> {
        for (const child of node.children()) {
          yield child
          yield* child.descendants()
        }
      },
    }
    heapRootById.set(obj.id, node)
    return node
  }

  /**
   * Direct children of a heap object: property leaves in insertion order
   * (objects) or elements ascending (arrays). A property/element that holds a
   * ref is a pointer LEAF (edge to the target's own card) — never a nested
   * child, so the tree stays finite (containment-not-indirection).
   */
  function buildHeapChildren(obj: JsHeapObject, root: ValueNode): readonly ValueNode[] {
    const out: ValueNode[] = []
    if (obj.kind === 'array') {
      for (const i of arrayIndices(obj))
        out.push(buildLeaf(elemLoc(obj.id, i), `[${i}]`, getProp(obj, String(i)), [i], root))
      for (const [key, v] of obj.props) {
        if (key !== 'length' && arrayIndex(key) === null)
          out.push(buildLeaf(propLoc(obj.id, key), key, v, [key], root))
      }
      return out
    }
    for (const [key, v] of obj.props)
      out.push(buildLeaf(propLoc(obj.id, key), key, v, [key], root, undefined, undefined, hintFor(obj, key, v)))
    return out
  }

  // ---- Root enumeration ----

  function ensureRootIndex(): void {
    if (rootsArray)
      return
    const ctx = context()
    const roots: ValueNode[] = []
    const seen = new Set<string>() // duplicate parameter/body scope keys share one group
    const frameGroups = new Map<number, ValueScope[]>()

    function considerBinding(name: string, binding: JsBinding, frameId: number, scope: ValueNode['scope']): ValueNode | undefined {
      // Hoisted-but-uninitialized (`let`/`const` in its TDZ) bindings have not
      // "come into existence" yet — reading one throws in real JS — so they are
      // hidden until their declaration executes.
      if (!binding.initialized)
        return
      const loc = binding.loc ?? bindingLoc(frameId, name)
      if (seen.has(loc.key))
        return
      seen.add(loc.key)
      const node = buildLeaf(loc, name, binding.value, [], null, scope, name)
      roots.push(node)
      rootByKey.set(loc.key, node)
      return node
    }

    function considerFrameBindings(frameIdx: number, kind: ValueScope['kind']): void {
      const frame = ctx.frames[frameIdx]
      const groups = new Map<string, { key: string, label: string, kind: ValueScope['kind'], bindings: ValueNode[], returnValue?: ValueNode }>()
      for (let s = frame.scopes.length - 1; s >= 0; s--) {
        const scope = frame.scopes[s]
        const key = scope.blockId === undefined ? `f${frame.frameId}` : `f${frame.frameId}:s${scope.blockId}`
        let group = groups.get(key)
        if (!group) {
          const label = frameIdx === 0 ? 'Module' : `${frame.name}() · call ${frame.frameId}`
          group = { key, label: scope.blockId === undefined ? label : `${label} · block L${(scope.source?.startPosition.row ?? 0) + 1}`, kind, bindings: [] }
          groups.set(key, group)
          scopeGroups.push(group)
        }
        if (s === frame.scopes.length - 1 && frame.returnValue !== undefined) {
          const loc = bindingLoc(frame.frameId, '<return>')
          group.returnValue = buildLeaf(loc, 'Return value', frame.returnValue, [], null, kind)
          roots.push(group.returnValue)
          rootByKey.set(loc.key, group.returnValue)
        }
        for (const [name, binding] of scope) {
          const node = considerBinding(name, binding, frame.frameId, kind)
          if (node)
            group.bindings.push(node)
        }
      }
      // Enumeration above preserves the existing innermost-first inspector.
      // The explicit stack exposes the same groups in lexical nesting order.
      frameGroups.set(frame.frameId, [...groups.values()].reverse())
    }

    const frames = ctx.frames
    const currentIdx = frames.length - 1

    // 1. Current frame's bindings → 'local' — but ONLY when it is not the global
    //    frame. At top level (frames === [global]) there is no distinct "local"
    //    group: top-level `let`/`const` ARE globals (handled by step 3).
    if (currentIdx > 0)
      considerFrameBindings(currentIdx, 'local')
    // 2. Intermediate caller frames (nearest current first) → 'caller' (dimmed).
    for (let fi = currentIdx - 1; fi >= 1; fi--)
      considerFrameBindings(fi, 'caller')
    // 3. Global frame (frames[0]) → 'global'.
    considerFrameBindings(0, 'global')
    const global = frameGroups.get(frames[0].frameId)![0]
    const scopeFrames = frames.map((frame, index) => ({
      key: `f${frame.frameId}`,
      label: index === 0 ? 'Module' : `${frame.name}() · call ${frame.frameId}`,
      compactLabel: index === 0 ? 'Module' : `Call ${frame.frameId}`,
      scopes: frameGroups.get(frame.frameId)!.filter(scope => scope !== global),
    }))
    const activeFrame = ctx.halted ? null : scopeFrames[currentIdx]
    scopeStack = {
      global,
      frames: scopeFrames,
      activeFrameKey: activeFrame?.key ?? null,
      activeScopeKey: activeFrame ? activeFrame.scopes.at(-1)?.key ?? global.key : null,
    }
    // 4. Reachable heap objects, ascending id → 'heap'. Post-GC the heap holds
    //    only reachable objects; ids are monotonic (Map preserves insertion
    //    order), but sort defensively.
    const heapIds = [...ctx.heap.objects.keys()].sort((a, b) => a - b)
    for (const id of heapIds) {
      const node = buildHeapNode(ctx.heap.objects.get(id)!)
      roots.push(node)
      rootByKey.set(node.loc.key, node)
    }

    rootsArray = roots
  }

  // ---- Internal accessors (delegated to by the public lens) ----

  function getRoots(): ValueNode[] {
    ensureRootIndex()
    return rootsArray!
  }

  function resolveAt(key: string): ValueNode | null {
    ensureRootIndex()
    // Direct root hit (binding or heap object).
    const root = rootByKey.get(key)
    if (root)
      return root
    // Contained property/element: `#<id>.<prop>` or `#<id>[<i>]`.
    const m = key.match(/^#(\d+)[.[]/)
    if (!m)
      return null
    const heapRoot = heapRootById.get(Number(m[1]))
    if (!heapRoot)
      return null
    for (const child of heapRoot.children())
      atCache.set(child.loc.key, child)
    return atCache.get(key) ?? null
  }

  function getPointers(): PointerEdge[] {
    if (pointersArray)
      return pointersArray
    const edges: PointerEdge[] = []
    const consider = (n: ValueNode): void => {
      const p = n.pointer
      if (n.kind === 'pointer' && p && !p.isNull)
        edges.push({ from: n, to: p.target, dangling: p.targetRoot === null })
    }
    for (const root of getRoots()) {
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
    for (const edge of getPointers()) {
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

  return {
    scopeStack() {
      ensureFresh()
      ensureRootIndex()
      return scopeStack!
    },
    scopes() {
      ensureFresh()
      ensureRootIndex()
      return scopeGroups
    },
    roots() {
      void version.value
      ensureFresh()
      return getRoots()
    },
    at(where) {
      void version.value
      ensureFresh()
      // Object producers return null for numeric (byte-grid) queries — JS values
      // have no addresses (design §3 / brief).
      if (typeof where === 'number')
        return null
      const key = where.key
      if (atCache.has(key))
        return atCache.get(key)!
      const result = resolveAt(key)
      atCache.set(key, result)
      return result
    },
    pointers() {
      void version.value
      ensureFresh()
      return getPointers()
    },
    referrersOf(where) {
      void version.value
      ensureFresh()
      if (typeof where === 'number')
        return []
      const target = resolveAt(where.key)
      if (!target)
        return []
      return getReferrers().get(target.root.loc.key) ?? []
    },
  }
}
