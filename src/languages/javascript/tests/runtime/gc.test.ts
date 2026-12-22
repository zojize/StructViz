// Mark-and-sweep GC + neutral event-emission coverage (Task 5 / B4).
//
// Two lenses are exercised: the reachability semantics of the tracing collector
// (orphans, cycles, re-reachability, one-sweep transitive collection) and the
// per-step event batch the adapter (Task 6) will drain (alloc/write/ref/free/
// stdout — shapes + ordering pinned here so the mapping stays honest).
import type { Parser } from 'web-tree-sitter'
import type { InterpEvent, JsRef } from '~/languages/javascript/runtime/types'
import { beforeAll, describe, expect, it } from 'vitest'
import { getJsParser, getVar, runSteps, toPlain } from './harness'

let parser: Parser
beforeAll(async () => {
  parser = await getJsParser()
})

/** All events across every step, flattened in emit order. */
function allEvents(snapshots: { events: InterpEvent[] }[]): InterpEvent[] {
  return snapshots.flatMap(s => s.events)
}

describe('tracing collection semantics', () => {
  it('collects only objects whose last reference was removed by array truncation', () => {
    const { context, snapshots, error } = runSteps(parser, `const kept = { n: 1 };
const array = [kept, { n: 2 }];
array.length = 0;
console.log(array[0], array[1]);`)
    expect(error).toBeNull()
    expect(snapshots[2].collected).toEqual([3])
    expect(snapshots[2].heapIds).toEqual([1, 2])
    expect(context.stdout).toBe('undefined undefined\n')
    expect(toPlain(context, getVar(context, 'array'))).toEqual([])
    expect(toPlain(context, getVar(context, 'kept'))).toEqual({ n: 1 })
  })

  it('collects an object the moment it becomes unreachable (orphan)', () => {
    const { snapshots, context } = runSteps(parser, `let a = { v: 1 };
a = { v: 2 };`)
    // Step 1 replaces a's ref: the first object is now unreachable and swept.
    expect(snapshots[1].allocated).toEqual([2])
    expect(snapshots[1].collected).toEqual([1])
    expect(context.heap.objects.has(1)).toBe(false)
    expect(context.heap.objects.has(2)).toBe(true)
  })

  it('collects an unreachable CYCLE in one sweep (tracing, not refcounting)', () => {
    // a ⇄ b reference each other. A refcount collector sees each with count 1
    // forever; a tracing collector reclaims both once no ROOT reaches them.
    const { snapshots, context } = runSteps(parser, `let a = { v: 1 };
let b = { v: 2 };
a.other = b;
b.other = a;
a = null;
b = null;`)
    const collectIdx = snapshots.findIndex(s => s.collected.length > 0)
    expect(collectIdx).toBeGreaterThan(0)
    // The step BEFORE collection is `a = null`: one link into the cycle is gone,
    // yet BOTH objects are still alive (reachable via b) — nothing collected.
    expect(snapshots[collectIdx - 1].collected).toEqual([])
    expect(snapshots[collectIdx - 1].heapIds).toEqual([1, 2])
    // `b = null` drops the last root: the whole cycle falls in a single sweep.
    expect(snapshots[collectIdx].collected.slice().sort((x, y) => x - y)).toEqual([1, 2])
    expect(snapshots.filter(s => s.collected.length > 0)).toHaveLength(1)
    expect(context.heap.objects.size).toBe(0)
  })

  it('keeps an object reachable through any live root, then collects it when the last drops', () => {
    const { snapshots, context } = runSteps(parser, `let a = { v: 1 };
let b = a;
a = null;
b = null;`)
    // While a OR b holds the ref the object survives; only b = null orphans it.
    const collectSteps = snapshots.filter(s => s.collected.length > 0)
    expect(collectSteps).toHaveLength(1)
    expect(collectSteps[0].collected).toEqual([1])
    // The a = null step (index 2) removed one alias but collected nothing.
    expect(snapshots[2].collected).toEqual([])
    expect(snapshots[2].heapIds).toEqual([1])
    expect(context.heap.objects.size).toBe(0)
  })

  it('collects a nested unreachable-from-unreachable subgraph in one sweep', () => {
    const { snapshots, context } = runSteps(parser, `let root = { child: { grand: null } };
root.child.grand = { v: 1 };
root = null;`)
    const collectStep = snapshots.find(s => s.collected.length > 0)!
    // root, root.child, and root.child.grand — three levels — all reclaimed at once.
    expect(collectStep.collected.slice().sort((x, y) => x - y)).toEqual([1, 2, 3])
    expect(context.heap.objects.size).toBe(0)
  })

  it('never reuses a collected id (the alloc counter is untouched by sweep)', () => {
    const { snapshots, context } = runSteps(parser, `let a = { v: 1 };
a = null;
let b = { v: 2 };`)
    expect(allEvents(snapshots).filter(e => e.kind === 'free').map(e => e.id)).toEqual([1])
    // b allocates a FRESH id (2), never recycling the swept 1.
    expect(snapshots.flatMap(s => s.allocated)).toEqual([1, 2])
    expect((getVar(context, 'b') as JsRef).ref).toBe(2)
    expect(context.heap.objects.has(1)).toBe(false)
  })
})

describe('collection only runs at the statement boundary (temporaries never vanish mid-statement)', () => {
  it('keeps an object created AND bound within one statement', () => {
    const { snapshots, context } = runSteps(parser, `let node = { value: 1, next: null };`)
    expect(snapshots[0].allocated).toEqual([1])
    expect(snapshots[0].collected).toEqual([])
    expect(context.heap.objects.size).toBe(1)
  })

  it('keeps every object of a graph built entirely within one statement', () => {
    // If GC ran BETWEEN the three allocations, an inner object (not yet linked
    // to any root) could be swept. It never runs mid-statement, so all survive.
    const { snapshots, context } = runSteps(parser, `let list = { v: 1, next: { v: 2, next: { v: 3, next: null } } };`)
    expect(snapshots[0].allocated).toEqual([1, 2, 3])
    expect(snapshots[0].collected).toEqual([])
    expect(context.heap.objects.size).toBe(3)
  })

  it('sweeps a within-statement temporary AT the boundary — not before, not never', () => {
    // { a: 1 } is created, its .a read (so the read must succeed — proving no
    // mid-statement collection), then discarded → swept exactly at the boundary.
    const { snapshots, context } = runSteps(parser, `let x = ({ a: 1 }).a;`)
    expect(snapshots[0].allocated).toEqual([1])
    expect(snapshots[0].collected).toEqual([1])
    expect(getVar(context, 'x')).toBe(1)
    expect(context.heap.objects.size).toBe(0)
  })
})

describe('event batch ordering (allocs/writes/refs, then frees, then the step boundary)', () => {
  it('places every non-free event before the frees, with frees contiguous at the end', () => {
    // Step 1 (`box.item = { v: 2 }`) exercises ref + alloc + write + free together.
    const { snapshots } = runSteps(parser, `let box = { item: { v: 1 } };
box.item = { v: 2 };`)
    const kinds = snapshots[1].events.map(e => e.kind)
    const firstFree = kinds.indexOf('free')
    expect(firstFree).toBeGreaterThan(0)
    // all non-free kinds present and before the first free
    expect(kinds.slice(0, firstFree)).toContain('ref')
    expect(kinds.slice(0, firstFree)).toContain('alloc')
    expect(kinds.slice(0, firstFree)).toContain('write')
    // nothing after the first free is anything but a free
    expect(kinds.slice(firstFree).every(k => k === 'free')).toBe(true)
  })

  it('orders a simple replace as [alloc, write, free]', () => {
    const { snapshots } = runSteps(parser, `let a = { v: 1 };
a = { v: 2 };`)
    expect(snapshots[1].events.map(e => e.kind)).toEqual(['alloc', 'write', 'free'])
  })

  it('emits the frees last even when the statement itself only writes', () => {
    const { snapshots } = runSteps(parser, `let a = { v: 1 };
let b = { v: 2 };
a.other = b;
b.other = a;
a = null;
b = null;`)
    const collectStep = snapshots.find(s => s.collected.length > 0)!
    // `b = null` → [write f0:b, free #1, free #2]
    expect(collectStep.events.map(e => e.kind)).toEqual(['write', 'free', 'free'])
  })
})

describe('event shapes (pinned for the Task 6 1:1 map)', () => {
  it('alloc — id / #id loc / Object|Array label', () => {
    const { snapshots } = runSteps(parser, `let o = { };
let a = [];`)
    expect(snapshots[0].events[0]).toEqual({
      kind: 'alloc',
      id: 1,
      loc: { key: '#1', address: null },
      label: 'Object',
    })
    expect(snapshots[1].events[0]).toEqual({
      kind: 'alloc',
      id: 2,
      loc: { key: '#2', address: null },
      label: 'Array',
    })
  })

  it('binding write — field target f<frameId>:<name> with empty path', () => {
    const { snapshots } = runSteps(parser, `let o = { };`)
    expect(snapshots[0].events).toContainEqual({
      kind: 'write',
      target: { kind: 'field', loc: { key: 'f0:o', address: null }, path: [] },
    })
  })

  it('local (callee) binding write carries the per-call frame id', () => {
    const { snapshots } = runSteps(parser, `function f() { let local = 1; return local; }
let r = f();`)
    // The first call gets frameId 1 → its binding loc is f1:local.
    const writes = allEvents(snapshots).filter(e => e.kind === 'write')
    expect(writes.some(w => w.target.kind === 'field' && w.target.loc.key === 'f1:local')).toBe(true)
  })

  it('property write — containing #id loc + [prop] path', () => {
    const { snapshots } = runSteps(parser, `let o = { };
o.x = 5;`)
    expect(snapshots[1].events).toContainEqual({
      kind: 'write',
      target: { kind: 'field', loc: { key: '#1', address: null }, path: ['x'] },
    })
  })

  it('array-index write — numeric path element', () => {
    const { snapshots } = runSteps(parser, `let a = [];
a[0] = 9;`)
    expect(snapshots[1].events).toContainEqual({
      kind: 'write',
      target: { kind: 'field', loc: { key: '#1', address: null }, path: [0] },
    })
  })

  it('ref — from the reading binding, to the referenced #id', () => {
    const { snapshots } = runSteps(parser, `let a = { v: 1 };
let b = a;`)
    expect(snapshots[1].events).toContainEqual({
      kind: 'ref',
      from: { kind: 'field', loc: { key: 'f0:a', address: null }, path: [] },
      to: { key: '#1', address: null },
    })
  })

  it('ref — from a property read that yields a ref', () => {
    const { snapshots } = runSteps(parser, `let inner = { v: 1 };
let outer = { inner: inner };
let got = outer.inner;`)
    // outer is #2, inner is #1. Reading outer.inner: ref(outer→#2), ref(#2.inner→#1).
    expect(snapshots[2].events).toContainEqual({
      kind: 'ref',
      from: { kind: 'field', loc: { key: '#2', address: null }, path: ['inner'] },
      to: { key: '#1', address: null },
    })
  })

  it('free — id + gc-unreachable reason', () => {
    const { snapshots } = runSteps(parser, `let a = { v: 1 };
a = null;`)
    expect(snapshots[1].events).toContainEqual({
      kind: 'free',
      id: 1,
      reason: 'gc-unreachable',
    })
  })

  it('stdout — one event per console.log line (text includes newline)', () => {
    const { snapshots } = runSteps(parser, `console.log("hi", 42);`)
    expect(snapshots[0].events).toContainEqual({ kind: 'stdout', text: 'hi 42\n' })
  })

  it('literal construction does NOT emit prop writes (alloc covers it; only assignments write)', () => {
    const { snapshots } = runSteps(parser, `let o = { a: 1, b: 2 };`)
    const writes = snapshots[0].events.filter(e => e.kind === 'write')
    // exactly ONE write — the binding of o — never one per literal property.
    expect(writes).toHaveLength(1)
    expect(writes[0].target.kind === 'field' && writes[0].target.loc.key).toBe('f0:o')
  })

  // Controller item 2 (Task 6): `.push`/`.pop` mutate the array but bypass
  // writeLValue — they now mirror its event emission so a pushed/popped slot is
  // visible to the event stream exactly like `arr[i] = v` is.
  it('array .push(scalar) — write on the array loc with numeric index path, no ref', () => {
    const { snapshots } = runSteps(parser, `let a = [];
a.push(9);`)
    expect(snapshots[1].events).toContainEqual({
      kind: 'write',
      target: { kind: 'field', loc: { key: '#1', address: null }, path: [0] },
    })
    // 9 is a scalar → no reference edge is created from the slot.
    const refsToSlot = snapshots[1].events.filter(e => e.kind === 'ref' && e.from.kind === 'field' && e.from.loc.key === '#1')
    expect(refsToSlot).toHaveLength(0)
  })

  it('array .push(object) — write on the slot PLUS a ref recording the new edge', () => {
    const { snapshots } = runSteps(parser, `let a = [];
let o = { };
a.push(o);`)
    // a is #1, o is #2. Pushing o writes slot 0 and creates edge #1[0] → #2.
    expect(snapshots[2].events).toContainEqual({
      kind: 'write',
      target: { kind: 'field', loc: { key: '#1', address: null }, path: [0] },
    })
    expect(snapshots[2].events).toContainEqual({
      kind: 'ref',
      from: { kind: 'field', loc: { key: '#1', address: null }, path: [0] },
      to: { key: '#2', address: null },
    })
  })

  it('array .pop() — write on the vacated slot (index len-1)', () => {
    const { snapshots } = runSteps(parser, `let a = [7];
a.pop();`)
    expect(snapshots[1].events).toContainEqual({
      kind: 'write',
      target: { kind: 'field', loc: { key: '#1', address: null }, path: [0] },
    })
  })

  it('array .pop() on an EMPTY array changes nothing — no write', () => {
    const { snapshots } = runSteps(parser, `let a = [];
a.pop();`)
    expect(snapshots[1].events.filter(e => e.kind === 'write')).toHaveLength(0)
  })
})

// The collector runs AT a `yield`, and a `yield` is not always a fully-unwound
// statement boundary — the evaluator can be paused holding a value that has
// been evaluated but not yet stored in any binding or reachable object (a
// return value awaiting its completion, accumulated call arguments, a literal
// under construction). Those airborne values are registered in
// `context.pendingRoots` and must survive the sweep; a genuinely dead temporary
// must still be collected. (Regression: without the in-flight roots the core
// factory / linked-list pattern collapsed — the caller received a dangling ref
// and the heap emptied.)
describe('in-flight values survive GC across a yield (returns / arguments / literals)', () => {
  it('a factory returning a FRESH OBJECT survives — the whole linked list is intact', () => {
    // Each `return { value, next }` is airborne across the return yield (bound
    // to nothing). Pre-fix, GC swept it there and every node dangled.
    const { context, snapshots } = runSteps(parser, `function node(v, next) { return { value: v, next: next }; }
let head = node(1, node(2, node(3, null)));`)
    expect(toPlain(context, getVar(context, 'head'))).toEqual({
      value: 1,
      next: { value: 2, next: { value: 3, next: null } },
    })
    expect(context.heap.objects.size).toBe(3)
    // Nothing was ever collected — no node was reclaimed mid-flight.
    expect(snapshots.flatMap(s => s.collected)).toEqual([])
  })

  it('a factory returning a FRESH ARRAY survives', () => {
    const { context, snapshots } = runSteps(parser, `function pair(a, b) { return [a, b]; }
let p = pair(1, pair(2, 3));`)
    expect(toPlain(context, getVar(context, 'p'))).toEqual([1, [2, 3]])
    expect(context.heap.objects.size).toBe(2)
    expect(snapshots.flatMap(s => s.collected)).toEqual([])
  })

  it('a fresh-literal argument survives while a SIBLING argument\'s call yields', () => {
    // `{ v: 42 }` is evaluated and parked in the arg accumulator, then `g()`
    // runs a statement (a yield). Pre-fix the parked object was swept there, so
    // `use` returned a dangling ref.
    const { context } = runSteps(parser, `function use(a, b) { return a; }
function g() { let t = 1; return t; }
let r = use({ v: 42 }, g());`)
    expect(toPlain(context, getVar(context, 'r'))).toEqual({ v: 42 })
    expect(context.heap.objects.size).toBe(1)
  })

  it('an object LITERAL UNDER CONSTRUCTION survives a nested yielding call', () => {
    // The outer `{ x: ... }` is allocated but bound to nothing while
    // `makeObj()` executes a statement (a yield). Pre-fix the half-built outer
    // object was swept, then its `x` was set on a dead object.
    const { context } = runSteps(parser, `function makeObj() { let inner = { v: 7 }; return inner; }
let a = { x: makeObj() };`)
    expect(toPlain(context, getVar(context, 'a'))).toEqual({ x: { v: 7 } })
    expect(context.heap.objects.size).toBe(2)
  })

  it('control — binding the object BEFORE returning it still works (the pre-fix hole was unbound values only)', () => {
    // `o` is a live binding across the return yield, so this survived even
    // before the fix — proving the hole was specifically UNBOUND in-flight
    // values, not returns in general. Must stay green.
    const { context } = runSteps(parser, `function make() { let o = { v: 1 }; return o; }
let x = make();`)
    expect(toPlain(context, getVar(context, 'x'))).toEqual({ v: 1 })
    expect(context.heap.objects.size).toBe(1)
  })
})
