// test/adapters/values-js.test.ts
//
// Contract tests for the JavaScript values lens (design §3 / §3.1). Drives the
// REAL jsInterp interpreter through the js adapter (like values-cpp.test.ts
// drives cpp) with small programs, then asserts the lens's roots/at/pointers/
// referrers behavior, total-function guarantee, per-version memoization, and
// post-GC removal. This is the values-cpp matrix reinterpreted for an
// addressless object graph: keys are synthetic (`#id`, `f<frameId>:<name>`,
// `#id.prop`, `#id[i]`), every `loc.address` is null, and heap objects are
// their own root cards (a ref-holding binding/property is a pointer edge to
// that card, never an inline child).
import type { Parser } from 'web-tree-sitter'
import type { AdapterHandle } from '~/language-support/contract/adapter'
import type { Loc, ValueNode, ValuesLens } from '~/language-support/contract/values'
import { beforeAll, describe, expect, it } from 'vitest'
import { computed, markRaw, ref } from 'vue'
import { arrowOf } from '~/visualization/values'
import { useJsAdapter } from '../adapter'
import { getJsParser } from './runtime/harness'

let parser: Parser

beforeAll(async () => {
  parser = await getJsParser()
})

interface Harness {
  adapter: AdapterHandle
  lens: ValuesLens
}

function makeHarness(source: string): Harness {
  const code = ref(source)
  const tree = computed(() => {
    const t = parser.parse(code.value)
    return t ? markRaw(t) : undefined
  })
  const adapter = useJsAdapter(code, tree)
  adapter.init()
  expect(adapter.values).not.toBeNull()
  return { adapter, lens: adapter.values! }
}

/** Step the adapter to program completion (JS has no breakpoint construct). */
function stepToEnd(adapter: AdapterHandle, max = 2000): void {
  for (let i = 0; i < max; i++) {
    if (adapter.state.halted)
      return
    if (adapter.step().done)
      return
  }
}

/** Step until a root with `varName` appears (used to pause inside a call). */
function stepUntilRoot(adapter: AdapterHandle, lens: ValuesLens, varName: string, max = 2000): void {
  for (let i = 0; i < max; i++) {
    if (lens.roots().some(r => r.varName === varName))
      return
    if (adapter.state.halted || adapter.step().done)
      return
  }
}

/** Step until `predicate()` holds (used to pause at a specific call depth). */
function stepUntil(adapter: AdapterHandle, predicate: () => boolean, max = 2000): void {
  for (let i = 0; i < max; i++) {
    if (predicate())
      return
    if (adapter.state.halted || adapter.step().done)
      return
  }
}

function rootByName(lens: ValuesLens, name: string): ValueNode | undefined {
  return lens.roots().find(r => r.varName === name)
}

function rootByKey(lens: ValuesLens, key: string): ValueNode | undefined {
  return lens.roots().find(r => r.loc.key === key)
}

/** A synthetic query Loc (object producers key on `key`; address is always null). */
function loc(key: string): Loc {
  return { key, address: null }
}

// ── Programs ──────────────────────────────────────────────────────

// `node(1, node(2, null))`: arguments evaluate inner-first, so `node(2, null)`
// allocates #1 = {value:2, next:null} (the TAIL), then `node(1, #1)` allocates
// #2 = {value:1, next:#1} (the HEAD). `head` binds #2. Heap ids therefore run
// tail(#1) → head(#2) ascending, independent of list order.
const PROG_LIST = `
function node(value, next) {
  return { value: value, next: next };
}
let head = node(1, node(2, null));
`

// A global, a caller frame, and the current (callee) frame all live at the
// pause point (inside inner, after \`let z = 3\` runs).
const PROG_SCOPES = `
let g = 1;
function inner() {
  let z = 3;
  return z;
}
function outer() {
  let y = 2;
  return inner();
}
outer();
`

const PROG_OBJECT = `let obj = { name: "Alice", age: 30, active: true };`

const PROG_ARRAY = `let nums = [10, 20, 30];`

const PROG_SCALARS = `
let n = null;
let u = undefined;
let s = "hi";
let b = false;
let f = 3.5;
let i = 42;
`

// Two nodes born at ONE annotated factory literal: `tail` (next holds null) is
// allocated first, then `head` (next → tail). Both `next` leaves carry the same
// per-property hint; `value` (scalar) carries none. Ids are resolved via roots,
// not hardcoded — the hint travels with object identity, not position.
const PROG_HINTED = `
function node(value, next) {
  return { value: value, /** @arrow-position right @arrow-color #4ade80 @arrow-style horizontal */ next: next };
}
let tail = node(2, null);
let head = node(1, tail);
`

const PROG_MEMO = `let x = { v: 1 };
x.v = 2;`

const PROG_GC = `let head = { v: 1 };
head = null;`

// ── roots() ───────────────────────────────────────────────────────

describe('jsValuesLens · roots', () => {
  it.each([
    { body: 'missing();', expected: [{ i: '1' }] },
    { body: '{ const local = i + 1; missing(); }', expected: [{ i: '1' }, { local: '2' }] },
  ])('retains the loop and body bindings on a runtime error in $body', ({ body, expected }) => {
    const { adapter, lens } = makeHarness(`for (let i = 0; i < 3; i++) if (i === 1) ${body}`)
    stepToEnd(adapter)
    expect(adapter.state.error?.kind).toBe('runtime')
    const scopes = lens.scopeStack!().frames[0].scopes
    expect(scopes.map(scope => Object.fromEntries(scope.bindings.map(b => [b.label, b.display])))).toEqual(expected)
    expect(lens.scopes!()).toContain(scopes[0])
  })

  it('orders local (callee) → caller → global bindings with the right scopes', () => {
    const { adapter, lens } = makeHarness(PROG_SCOPES)
    stepUntilRoot(adapter, lens, 'z')
    const roots = lens.roots()
    expect(roots.map(r => r.varName)).toEqual(['z', 'y', 'g'])
    expect(roots.map(r => r.scope)).toEqual(['local', 'caller', 'global'])
    // varName carries through for the editor bridge; kinds come from the value.
    expect(roots.map(r => r.kind)).toEqual(['int', 'int', 'int'])
  })

  it('top-level bindings are global scope; heap objects follow ascending id', () => {
    const { adapter, lens } = makeHarness(PROG_LIST)
    stepToEnd(adapter)
    const roots = lens.roots()

    const globals = roots.filter(r => r.scope === 'global')
    const heap = roots.filter(r => r.scope === 'heap')
    // No 'local' group at top level — top-level `let` IS global.
    expect(roots.some(r => r.scope === 'local')).toBe(false)
    expect(globals.map(r => r.varName)).toEqual(['head'])
    // Two live heap Objects, ascending id, anonymous, labelled 'Object'.
    expect(heap.map(r => r.loc.key)).toEqual(['#1', '#2'])
    expect(heap.every(r => r.label === 'Object' && r.varName === null)).toBe(true)

    // Forest ordering: every global precedes every heap root.
    const scopes = roots.map(r => r.scope)
    expect(scopes.lastIndexOf('global')).toBeLessThan(scopes.indexOf('heap'))
  })

  it('labels arrays Array[n] and objects Object; arity is the child count', () => {
    const arr = makeHarness(PROG_ARRAY)
    stepToEnd(arr.adapter)
    const nums = rootByKey(arr.lens, '#1')!
    expect(nums.kind).toBe('array')
    expect(nums.label).toBe('Array[3]')
    expect(nums.arity).toBe(3)

    const obj = makeHarness(PROG_OBJECT)
    stepToEnd(obj.adapter)
    const o = rootByKey(obj.lens, '#1')!
    expect(o.kind).toBe('struct')
    expect(o.label).toBe('Object')
    expect(o.arity).toBe(3)
  })

  it('hides hoisted-but-uninitialized (TDZ) bindings until their declaration runs', () => {
    // Before the first statement executes, `a` is hoisted uninitialized —
    // roots() must not surface it. After the step it appears.
    const { adapter, lens } = makeHarness(`let a = { v: 1 };\nlet b = 2;`)
    expect(lens.roots().some(r => r.varName === 'a')).toBe(false)
    adapter.step() // let a = { v: 1 }
    expect(lens.roots().some(r => r.varName === 'a')).toBe(true)
    expect(lens.roots().some(r => r.varName === 'b')).toBe(false) // still hoisted
  })
})

// ── at() ──────────────────────────────────────────────────────────

describe('jsValuesLens · at', () => {
  it('resolves a heap object key and a property key; round-trips via the Loc', () => {
    const { adapter, lens } = makeHarness(PROG_LIST)
    stepToEnd(adapter)
    // #2 is the head node {value:1, next:#1}.
    const head2 = lens.at(loc('#2'))!
    expect(head2.loc.key).toBe('#2')
    expect(head2.kind).toBe('struct')
    // Property key resolves to the contained leaf with its path + label.
    const next = lens.at(loc('#2.next'))!
    expect(next.label).toBe('next')
    expect(next.path).toEqual(['next'])
    expect(next.kind).toBe('pointer')
    expect(next.pointer!.target.key).toBe('#1')
    expect(next.root.loc.key).toBe('#2')
    // A value leaf too.
    const val = lens.at(loc('#2.value'))!
    expect(val.display).toBe('1')
    // Round-trip: at(Loc) is stable within a version.
    expect(lens.at(next.loc)).toBe(next)
  })

  it('resolves an array element key with the [i] path', () => {
    const { adapter, lens } = makeHarness(PROG_ARRAY)
    stepToEnd(adapter)
    const el = lens.at(loc('#1[1]'))!
    expect(el.label).toBe('[1]')
    expect(el.path).toEqual([1])
    expect(el.kind).toBe('int')
    expect(el.display).toBe('20')
    expect(el.root.loc.key).toBe('#1')
  })

  it('resolves a binding key to its root node', () => {
    const { adapter, lens } = makeHarness(PROG_LIST)
    stepToEnd(adapter)
    const head = rootByName(lens, 'head')!
    expect(lens.at(head.loc)).toBe(head)
    expect(head.loc.key).toBe('f0:head') // global frame id 0
  })

  it('returns null for a numeric (byte-grid) query — JS has no addresses', () => {
    const { adapter, lens } = makeHarness(PROG_LIST)
    stepToEnd(adapter)
    expect(lens.at(42)).toBeNull()
    expect(lens.at(0)).toBeNull()
    expect(lens.at(-1)).toBeNull()
  })

  it('returns null for an unknown / malformed key', () => {
    const { adapter, lens } = makeHarness(PROG_LIST)
    stepToEnd(adapter)
    expect(lens.at(loc('#999'))).toBeNull()
    expect(lens.at(loc('#1.missing'))).toBeNull()
    expect(lens.at(loc('f0:missing'))).toBeNull()
    expect(lens.at(loc(''))).toBeNull()
    expect(lens.at(loc('null'))).toBeNull()
  })
})

// ── pointer nodes + arrowOf ───────────────────────────────────────

describe('jsValuesLens · pointer nodes', () => {
  it('a ref-holding binding is a pointer to its heap card', () => {
    const { adapter, lens } = makeHarness(PROG_LIST)
    stepToEnd(adapter)
    const head = rootByName(lens, 'head')!
    expect(head.kind).toBe('pointer')
    expect(head.pointer!.isNull).toBe(false)
    expect(head.pointer!.raw).toBeNull() // object refs carry no raw word
    expect(head.pointer!.target.key).toBe('#2')
    expect(head.pointer!.target.address).toBeNull()
    expect(head.pointer!.targetRoot!.loc.key).toBe('#2')
    expect(head.display).toBe('#2')
  })

  it('a null-holding binding is a null-pointer leaf (mirrors cpp NULL)', () => {
    const { adapter, lens } = makeHarness(PROG_SCALARS)
    stepToEnd(adapter)
    const n = rootByName(lens, 'n')!
    expect(n.kind).toBe('pointer')
    expect(n.pointer!.isNull).toBe(true)
    expect(n.pointer!.raw).toBeNull()
    expect(n.pointer!.target.key).toBe('null')
    expect(n.pointer!.targetRoot).toBeNull()
    expect(n.display).toBe('null')
  })

  it('scalar bindings carry kind + quoted/plain display', () => {
    const { adapter, lens } = makeHarness(PROG_SCALARS)
    stepToEnd(adapter)
    expect(rootByName(lens, 'u')!.kind).toBe('undefined')
    expect(rootByName(lens, 'u')!.display).toBe('undefined')
    expect(rootByName(lens, 's')!.kind).toBe('string')
    expect(rootByName(lens, 's')!.display).toBe('\'hi\'') // quoted
    expect(rootByName(lens, 'b')!.kind).toBe('bool')
    expect(rootByName(lens, 'b')!.display).toBe('false')
    expect(rootByName(lens, 'f')!.kind).toBe('float')
    expect(rootByName(lens, 'f')!.display).toBe('3.5')
    expect(rootByName(lens, 'i')!.kind).toBe('int')
    expect(rootByName(lens, 'i')!.display).toBe('42')
  })

  it('arrowOf produces a Loc-native {source,sourceSize,target} for a ref, null for a scalar', () => {
    const { adapter, lens } = makeHarness(PROG_LIST)
    stepToEnd(adapter)
    const head = rootByName(lens, 'head')!
    expect(arrowOf(head)).toEqual({
      source: head.loc,
      sourceSize: 0, // object producer: size is 0, not a byte span
      target: head.pointer!.target,
    })
    // The arrow's Locs are addressless (key-native glue).
    expect(arrowOf(head)!.source.address).toBeNull()
    expect(arrowOf(head)!.target.address).toBeNull()
    // A null-pointer still yields an arrow struct (isNull is upstream) but a
    // scalar leaf does not.
    const i = rootByName(lens, 'head')!.pointer!.targetRoot!.children().find(c => c.label === 'value')!
    expect(arrowOf(i)).toBeNull()
  })
})

describe('jsValuesLens · arrow hints (@arrow-* on object-literal properties)', () => {
  it('translates a per-property fieldHint into an EdgeHint on the pointer leaf', () => {
    const { adapter, lens } = makeHarness(PROG_HINTED)
    stepToEnd(adapter)
    // Resolve the head heap card via its binding's pointer target (no hardcoded id).
    const headNode = rootByName(lens, 'head')!.pointer!.targetRoot!
    const next = headNode.children().find(c => c.label === 'next')!
    expect(next.kind).toBe('pointer')
    expect(next.hint).toEqual({ direction: 'right', color: '#4ade80', style: 'horizontal' })
  })

  it('leaves a scalar property with no hint', () => {
    const { adapter, lens } = makeHarness(PROG_HINTED)
    stepToEnd(adapter)
    const headNode = rootByName(lens, 'head')!.pointer!.targetRoot!
    const value = headNode.children().find(c => c.label === 'value')!
    expect(value.kind).toBe('int')
    expect(value.hint).toBeUndefined()
  })

  it('carries the hint on a hinted property that holds null (null pointers render links)', () => {
    const { adapter, lens } = makeHarness(PROG_HINTED)
    stepToEnd(adapter)
    // tail = head.next; its own `next` holds null but still carries the hint.
    const tailNode = rootByName(lens, 'tail')!.pointer!.targetRoot!
    const next = tailNode.children().find(c => c.label === 'next')!
    expect(next.kind).toBe('pointer')
    expect(next.pointer!.isNull).toBe(true)
    expect(next.hint).toEqual({ direction: 'right', color: '#4ade80', style: 'horizontal' })
  })

  it('translates @arrow-fallback-style through to the EdgeHint', () => {
    // Exercises the fourth (conditional) translation line of hintFor on the JS
    // side — fallbackStyle rides along with style, exactly like cppValues.
    const { adapter, lens } = makeHarness(
      'let a = { /** @arrow-style horizontal @arrow-fallback-style orthogonal */ next: null };',
    )
    stepToEnd(adapter)
    const objNode = rootByName(lens, 'a')!.pointer!.targetRoot!
    const next = objNode.children().find(c => c.label === 'next')!
    expect(next.hint).toEqual({ direction: 'right', style: 'horizontal', fallbackStyle: 'orthogonal' })
  })
})

// ── children() / arity / laziness ─────────────────────────────────

describe('jsValuesLens · children + arity', () => {
  it('renders only stored slots in sparse arrays and preserves named edges', () => {
    const { adapter, lens } = makeHarness('const a = []; a[10000000] = 2; a[1] = null; a.extra = {}; console.log(a);')
    stepToEnd(adapter)
    const arr = rootByKey(lens, '#1')!
    expect(arr.label).toBe('Array[10000001]')
    expect(arr.arity).toBe(3)
    expect(arr.children().map(n => n.label)).toEqual(['[1]', '[10000000]', 'extra'])
    expect(lens.at(loc('#1[10000000]'))!.display).toBe('2')
    expect(lens.referrersOf(loc('#2')).map(n => n.label)).toEqual(['extra'])
    expect(adapter.state.stdout).toBe('[<1 empty slot>, null, <9999998 empty slots>, 2]\n')
  })

  it('lists object properties in insertion order with per-value kinds + paths', () => {
    const { adapter, lens } = makeHarness(PROG_OBJECT)
    stepToEnd(adapter)
    const o = rootByKey(lens, '#1')!
    const kids = o.children()
    expect(kids.map(k => k.label)).toEqual(['name', 'age', 'active'])
    expect(kids.map(k => k.kind)).toEqual(['string', 'int', 'bool'])
    expect(kids.map(k => k.display)).toEqual(['\'Alice\'', '30', 'true'])
    expect(kids.map(k => k.path)).toEqual([['name'], ['age'], ['active']])
    expect(o.arity).toBe(kids.length)
  })

  it('lists array elements ascending with [i] labels + numeric paths', () => {
    const { adapter, lens } = makeHarness(PROG_ARRAY)
    stepToEnd(adapter)
    const arr = rootByKey(lens, '#1')!
    const kids = arr.children()
    expect(kids.map(k => k.label)).toEqual(['[0]', '[1]', '[2]'])
    expect(kids.map(k => k.display)).toEqual(['10', '20', '30'])
    expect(kids.map(k => k.path)).toEqual([[0], [1], [2]])
  })

  it('memoizes children (stable array identity) and keeps arity cheap', () => {
    const { adapter, lens } = makeHarness(PROG_OBJECT)
    stepToEnd(adapter)
    const o = rootByKey(lens, '#1')!
    // arity is available without materializing children.
    expect(o.arity).toBe(3)
    expect(o.children()).toBe(o.children()) // memoized identity
  })

  it('descendants() are the direct property leaves; a pointer target is NOT a descendant (containment)', () => {
    const { adapter, lens } = makeHarness(PROG_LIST)
    stepToEnd(adapter)
    const head2 = rootByKey(lens, '#2')! // {value:1, next:#1}
    const desc = [...head2.descendants()]
    expect(desc.map(d => d.label)).toEqual(['value', 'next'])
    // The `next` pointer's target root (#1) is a SEPARATE card, never a child.
    const nextTarget = desc.find(d => d.label === 'next')!.pointer!.targetRoot!
    expect(nextTarget.loc.key).toBe('#1')
    expect(desc).not.toContain(nextTarget)
  })
})

// ── pointers() + referrersOf() ────────────────────────────────────

describe('jsValuesLens · pointers + referrers', () => {
  it('refreshes referrers when queried first after each step', () => {
    const { adapter, lens } = makeHarness('let a = {}; let b = a; a = null; b = null;')
    const target = loc('#1')
    const referrers = () => lens.referrersOf(target).map(node => node.label)
    adapter.step()
    expect(referrers()).toEqual(['a'])
    adapter.step()
    expect(referrers()).toEqual(['a', 'b'])
    adapter.step()
    expect(referrers()).toEqual(['b'])
    adapter.step()
    expect(referrers()).toEqual([])
  })

  it('updates a computed that only reads referrersOf, even with a warm cache', () => {
    const { adapter, lens } = makeHarness('const a = {}; const b = { next: a }; b.next = null;')
    const target = loc('#1')
    adapter.step()
    expect(lens.referrersOf(target)).toHaveLength(1)
    const keys = computed(() => lens.referrersOf(target).map(node => node.loc.key))
    expect(keys.value).toEqual(['f0:a'])
    adapter.step()
    expect(keys.value).toEqual(['f0:a', '#2.next'])
    adapter.step()
    expect(keys.value).toEqual(['f0:a'])
  })

  it('enumerates every non-null edge — binding→object and object→object', () => {
    const { adapter, lens } = makeHarness(PROG_LIST)
    stepToEnd(adapter)
    const edges = lens.pointers()
    // head → #2 (binding edge); #2.next → #1 (property edge). #1.next is null
    // → no edge. Nothing dangling (a live ref always has a live target).
    expect(edges).toHaveLength(2)
    expect(edges.every(e => !e.dangling)).toBe(true)
    const pairs = edges.map(e => [e.from.loc.key, e.to.key]).sort()
    expect(pairs).toEqual([['#2.next', '#1'], ['f0:head', '#2']])
  })

  it('referrersOf returns every pointer whose target root contains the query', () => {
    const { adapter, lens } = makeHarness(PROG_LIST)
    stepToEnd(adapter)
    // #2 (head node) is referenced by the `head` binding.
    const toHead = lens.referrersOf(loc('#2'))
    expect(toHead.map(r => r.loc.key)).toEqual(['f0:head'])
    // #1 (tail node) is referenced by #2's `next` property.
    const toTail = lens.referrersOf(loc('#1'))
    expect(toTail.map(r => r.loc.key)).toEqual(['#2.next'])
    // Querying a property resolves to its owning root's referrers.
    expect(lens.referrersOf(loc('#1.value')).map(r => r.loc.key)).toEqual(['#2.next'])
  })

  it('the bound object is referenced by its binding; unknown/numeric queries are empty', () => {
    const { adapter, lens } = makeHarness(PROG_OBJECT)
    stepToEnd(adapter)
    // The `obj` binding holds the ref, so it IS a referrer of #1 (the
    // binding→object edge — the whole point of showing a pointer root).
    expect(lens.referrersOf(loc('#1')).map(r => r.loc.key)).toEqual(['f0:obj'])
    expect(lens.referrersOf(loc('#999'))).toEqual([])
    expect(lens.referrersOf(42)).toEqual([])
  })

  it('a program with only scalars/null has no pointer edges', () => {
    const { adapter, lens } = makeHarness(PROG_SCALARS)
    stepToEnd(adapter)
    expect(lens.pointers()).toHaveLength(0)
  })
})

// ── total-function guarantee ──────────────────────────────────────

describe('jsValuesLens · total functions', () => {
  it('never throws across a weird-key + numeric sweep and a full node walk', () => {
    const { adapter, lens } = makeHarness(PROG_LIST)
    stepToEnd(adapter)
    expect(() => {
      lens.roots()
      lens.pointers()
      for (const key of ['', '#', '#999', '#1.missing', '#1[99]', 'f0:missing', 'f9:x', 'null', '#abc', 'garbage']) {
        lens.at(loc(key))
        lens.referrersOf(loc(key))
      }
      for (const n of [-8, 0, 1, 42, 1e9]) {
        lens.at(n)
        lens.referrersOf(n)
      }
      for (const root of lens.roots()) {
        for (const node of [root, ...root.descendants()]) {
          void node.display
          void node.scalar
          void node.pointer
          void node.arity
          void node.live
          node.children()
        }
      }
    }).not.toThrow()
  })
})

// ── memoization ───────────────────────────────────────────────────

describe('jsValuesLens · memoization', () => {
  it('returns the same identities within a version', () => {
    const { adapter, lens } = makeHarness(PROG_MEMO)
    adapter.step() // let x = { v: 1 }
    expect(lens.at(loc('#1'))).toBe(lens.at(loc('#1')))
    expect(lens.roots()).toBe(lens.roots())
    expect(lens.pointers()).toBe(lens.pointers())
  })

  it('mints fresh identities after a step (version bump invalidates the cache)', () => {
    const { adapter, lens } = makeHarness(PROG_MEMO)
    adapter.step() // let x = { v: 1 }
    const before = lens.at(loc('#1'))!
    expect(before.children().find(c => c.label === 'v')!.display).toBe('1')
    adapter.step() // x.v = 2
    const after = lens.at(loc('#1'))
    expect(after).not.toBeNull()
    expect(after).not.toBe(before) // version bump minted a fresh node
    expect(after!.children().find(c => c.label === 'v')!.display).toBe('2')
  })
})

// ── post-GC removal ───────────────────────────────────────────────

describe('jsValuesLens · post-GC', () => {
  it('drops a collected object from at()/roots()/pointers() (no dead nodes)', () => {
    const { adapter, lens } = makeHarness(PROG_GC)
    adapter.step() // let head = { v: 1 }
    // Before: #1 is live, referenced by head.
    expect(lens.at(loc('#1'))).not.toBeNull()
    expect(rootByKey(lens, '#1')).toBeDefined()
    expect(lens.pointers().map(e => e.to.key)).toContain('#1')
    expect(rootByName(lens, 'head')!.pointer!.target.key).toBe('#1')

    adapter.step() // head = null → #1 orphaned → swept
    // After: the collected object is REMOVED, not marked dead.
    expect(lens.at(loc('#1'))).toBeNull()
    expect(rootByKey(lens, '#1')).toBeUndefined()
    expect(lens.roots().some(r => r.loc.key === '#1')).toBe(false)
    expect(lens.pointers()).toHaveLength(0) // head is null now → no edge
    expect(rootByName(lens, 'head')!.pointer!.isNull).toBe(true)
    // Never any live:false node.
    expect(lens.roots().every(r => r.live)).toBe(true)
  })
})

// ── adapter event drain + core state ──────────────────────────────

describe('js adapter · event drain + state', () => {
  it('drains the interpreter batch (alloc/write) BEFORE the step boundary event', () => {
    const { adapter } = makeHarness(PROG_OBJECT)
    adapter.step() // let obj = { ... }
    const kinds = adapter.recentEvents.value.map(e => e.kind)
    // Events: [step (from init), alloc, write, step (this step's boundary)].
    // The batch sits before THIS step's boundary (the last step event).
    const stepIdx = kinds.lastIndexOf('step')
    expect(stepIdx).toBeGreaterThan(0)
    expect(kinds.slice(0, stepIdx)).toContain('alloc')
    expect(kinds.slice(0, stepIdx)).toContain('write')
  })

  it('re-emits GC free events, then transitions halted at program end', () => {
    const { adapter } = makeHarness(PROG_GC)
    stepToEnd(adapter)
    const frees = adapter.recentEvents.value.filter(e => e.kind === 'free')
    expect(frees.some(e => e.kind === 'free' && e.id === 1 && e.reason === 'gc-unreachable')).toBe(true)
    expect(adapter.state.halted).toBe(true)
    // A trailing halt event closes the run.
    expect(adapter.recentEvents.value.some(e => e.kind === 'halt')).toBe(true)
  })

  it('surfaces stdout on core state and as stdout events', () => {
    const { adapter } = makeHarness(`console.log("hi", 42);`)
    stepToEnd(adapter)
    expect(adapter.state.stdout).toBe('hi 42\n')
    expect(adapter.recentEvents.value.some(e => e.kind === 'stdout' && e.text === 'hi 42\n')).toBe(true)
  })

  it('surfaces a runtime error (and its partial batch) on a throwing step', () => {
    // Calling a non-function throws mid-step; the partial batch (the ref read of
    // `x`) is re-emitted before the error event (controller item 3).
    const { adapter } = makeHarness(`let x = 5;\nx();`)
    stepToEnd(adapter)
    expect(adapter.state.error).not.toBeNull()
    expect(adapter.state.error!.kind).toBe('runtime')
    expect(adapter.state.halted).toBe(true)
    const kinds = adapter.recentEvents.value.map(e => e.kind)
    expect(kinds).toContain('error')
  })
})

// ── Folded T7 pins (from the T6 review) ───────────────────────────
//
// Recursion frame-key distinctness, live-cycle finiteness, caller-frame at(),
// and multi-referrer — the behaviors the T6 review flagged as demanded-but-
// unpinned. They guard the seams the Loc-keyed selection + FieldTable now lean
// on for the JS producer.

const PROG_RECURSION = `
function rec(n) {
  if (n === 0) { return 0; }
  return rec(n - 1);
}
rec(2);
`

// A caller frame (outer, f1) binds \`z\`; the current frame (inner, f2) binds \`q\`.
const PROG_CALLER_BINDING = `
function inner() {
  let q = 0;
  return q;
}
function outer() {
  let z = 5;
  return inner();
}
outer();
`

// a <-> b, both still rooted (live cycle) at program end.
const PROG_LIVE_CYCLE = `
let a = { other: null };
let b = { other: null };
a.other = b;
b.other = a;
`

describe('jsValuesLens · folded T7 pins', () => {
  it('recursion: the same-named binding in nested frames is DISTINCT cards (distinct frame keys)', () => {
    const { adapter, lens } = makeHarness(PROG_RECURSION)
    // Pause at the deepest point — three live rec frames each bind `n`.
    stepUntil(adapter, () => lens.roots().filter(r => r.varName === 'n').length >= 3)
    const nCards = lens.roots().filter(r => r.varName === 'n')
    expect(nCards).toHaveLength(3)
    // frameIds are monotonic per call (rec(2)=f1, rec(1)=f2, rec(0)=f3); roots
    // order is innermost local → callers, so keys run f3 → f2 → f1.
    expect(nCards.map(c => c.loc.key)).toEqual(['f3:n', 'f2:n', 'f1:n'])
    expect(new Set(nCards.map(c => c.loc.key)).size).toBe(3) // all distinct
    expect(nCards.map(c => c.scope)).toEqual(['local', 'caller', 'caller'])
    expect(nCards.map(c => c.display)).toEqual(['0', '1', '2'])
    // Each resolves independently via its own key.
    expect(lens.at(loc('f2:n'))!.display).toBe('1')
  })

  it('a live two-object cycle keeps pointers()/descendants() finite (containment, not indirection)', () => {
    const { adapter, lens } = makeHarness(PROG_LIVE_CYCLE)
    stepToEnd(adapter)
    // Both objects are still rooted (a, b hold them) — NOT collected.
    expect(rootByKey(lens, '#1')).toBeDefined()
    expect(rootByKey(lens, '#2')).toBeDefined()
    // Four edges: a→#1, b→#2 (bindings) and #1.other→#2, #2.other→#1 (props).
    const edges = lens.pointers()
    expect(edges).toHaveLength(4)
    expect(edges.every(e => !e.dangling)).toBe(true)
    expect(edges.map(e => [e.from.loc.key, e.to.key]).sort()).toEqual([
      ['#1.other', '#2'],
      ['#2.other', '#1'],
      ['f0:a', '#1'],
      ['f0:b', '#2'],
    ])
    // descendants() of a cyclic node is its OWN property leaves only — the
    // cycle never makes the walk infinite (a pointer target is an edge to a
    // separate card, never a child).
    const one = rootByKey(lens, '#1')!
    const desc = [...one.descendants()]
    expect(desc.map(d => d.label)).toEqual(['other'])
    expect(desc[0].pointer!.target.key).toBe('#2')
  })

  it('at() resolves a CALLER-frame binding key (f1:z) while paused in a callee', () => {
    const { adapter, lens } = makeHarness(PROG_CALLER_BINDING)
    stepUntil(adapter, () => lens.roots().some(r => r.varName === 'q'))
    // Paused inside inner (f2). `z` lives in the caller frame outer (f1).
    const z = lens.at(loc('f1:z'))
    expect(z).not.toBeNull()
    expect(z!.scope).toBe('caller')
    expect(z!.varName).toBe('z')
    expect(z!.display).toBe('5')
    // The current frame's own binding resolves too (distinct frame).
    expect(lens.at(loc('f2:q'))!.display).toBe('0')
  })

  it('referrersOf returns EVERY referrer when an object is aliased by multiple bindings', () => {
    const { adapter, lens } = makeHarness(`let x = { v: 1 };\nlet y = x;`)
    stepToEnd(adapter)
    // #1 is aliased by both x and y — referrersOf must surface both.
    expect(lens.referrersOf(loc('#1')).map(r => r.loc.key).sort()).toEqual(['f0:x', 'f0:y'])
  })
})

// ── @viz-layout grid producer (Task 7) ────────────────────────────
// The `@viz-layout grid …` comment sits above a lexical declaration whose
// initializer is an array literal. The hint is stamped on the array's HEAP
// object (so it travels with the object's identity), and jsValues copies it onto
// the array root card. Non-array initializers and re-bindings never re-stamp.

describe('jsValuesLens · @viz-layout grid', () => {
  it('stamps a bare grid layout on the OUTER array root, not the inner rows', () => {
    const { adapter, lens } = makeHarness(`/** @viz-layout grid */\nlet m = [[1, 2], [3, 4]];`)
    stepToEnd(adapter)
    const arr = rootByName(lens, 'm')!.pointer!.targetRoot!
    expect(arr.kind).toBe('array')
    expect(arr.layout).toEqual({ kind: 'grid' })
    // Inner rows are their own heap arrays and carry no layout of their own.
    const row0 = arr.children()[0].pointer!.targetRoot!
    expect(row0.kind).toBe('array')
    expect(row0.layout).toBeUndefined()
  })

  it('stamps grid cols on a flat array root', () => {
    const { adapter, lens } = makeHarness(`/** @viz-layout grid 3 */\nlet flat = [1, 2, 3, 4, 5, 6];`)
    stepToEnd(adapter)
    const arr = rootByName(lens, 'flat')!.pointer!.targetRoot!
    expect(arr.layout).toEqual({ kind: 'grid', cols: 3 })
  })

  it.each([
    { cols: 3, target: '[1_000_000_000]', length: 1_000_000_001, key: '#1[1000000000]', label: '[1000000000]' },
    { cols: 3, target: '[4_294_967_294]', length: 4_294_967_295, key: '#1[4294967294]', label: '[4294967294]' },
    { cols: 3, target: '.extra', length: 3, key: '#1.extra', label: 'extra' },
    { cols: 3, target: '[192]', length: 193, key: '#1[192]', label: '[192]' },
    { cols: 33, target: '[3]', length: 4, key: '#1[3]', label: '[3]' },
  ])('keeps indexed list labels and length for grid $cols with a$target', ({ cols, target, length, key, label }) => {
    const { adapter, lens } = makeHarness(`/** @viz-layout grid ${cols} */\nconst a = [1, , 2]; a${target} = 3;`)
    stepToEnd(adapter)
    expect(adapter.state.error).toBeNull()
    const array = rootByKey(lens, '#1')!
    expect(array.layout).toBeUndefined()
    expect(array.label).toBe(`Array[${length}]`)
    expect(array.arity).toBe(3)
    expect(array.children().map(child => [child.loc.key, child.label, child.display])).toEqual([
      ['#1[0]', '[0]', '1'],
      ['#1[2]', '[2]', '2'],
      [key, label, '3'],
    ])
  })

  it('keeps the last fitting cell in a grid even with trailing holes', () => {
    const { adapter, lens } = makeHarness(`/** @viz-layout grid 32 */
      const a = [];
      a[2047] = 7;
      a.length = 1_000_000_000;`)
    stepToEnd(adapter)
    expect(adapter.state.error).toBeNull()
    const array = rootByKey(lens, '#1')!
    expect(array.layout).toEqual({ kind: 'grid', cols: 32 })
    expect(array.label).toBe('Array[1000000000]')
    expect(array.children().map(child => child.path)).toEqual([[2047]])
  })

  it('re-binding the array to another name changes nothing (hint lives on the object)', () => {
    const { adapter, lens } = makeHarness(`/** @viz-layout grid 2 */\nlet m = [1, 2, 3, 4];\nlet k = m;`)
    stepToEnd(adapter)
    const viaM = rootByName(lens, 'm')!.pointer!.targetRoot!
    const viaK = rootByName(lens, 'k')!.pointer!.targetRoot!
    // Both bindings alias the SAME heap array — one stamp, seen through both.
    expect(viaK.loc.key).toBe(viaM.loc.key)
    expect(viaK.layout).toEqual({ kind: 'grid', cols: 2 })
  })

  it('ignores a layout annotation on a non-array (object) carrier', () => {
    const { adapter, lens } = makeHarness(`/** @viz-layout grid */\nlet o = { a: 1 };`)
    stepToEnd(adapter)
    const obj = rootByName(lens, 'o')!.pointer!.targetRoot!
    expect(obj.kind).toBe('struct')
    expect(obj.layout).toBeUndefined()
  })
})

describe('complete latest-step effects', () => {
  it('keeps all 400 writes even when bounded history evicts earlier events', () => {
    const { adapter } = makeHarness(`let a = []; a.push(${Array.from({ length: 400 }, (_, i) => i).join(',')}); console.log(a.length);`)
    adapter.step()
    adapter.step()
    expect(adapter.recentEvents.value.length).toBe(256)
    expect(adapter.lastStep.value.writes).toHaveLength(400)
    expect(adapter.lastStep.value.writes[0]).toMatchObject({ kind: 'value', path: [0] })
    expect(adapter.lastStep.value.writes[399]).toMatchObject({ kind: 'value', path: [399] })
    adapter.reset()
    expect(adapter.lastStep.value).toEqual({ reads: [], writes: [], changes: [] })
  })
  it('publishes partial writes from a failed step independently of step boundaries', () => {
    const { adapter } = makeHarness('let a = []; console.log(a.push(1), missing());')
    adapter.step()
    adapter.step()
    expect(adapter.state.error).not.toBeNull()
    expect(adapter.lastStep.value.writes).toContainEqual({ kind: 'value', loc: { key: '#1', address: null }, path: [0] })
  })
})
