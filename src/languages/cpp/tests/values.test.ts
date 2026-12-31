import type { useCppInterpreter as UseCppInterpreter } from '../runtime'
import type { AdapterHandle } from '~/language-support/contract/adapter'
// test/adapters/values-cpp.test.ts
//
// Contract tests for the cpp values lens (design §3). Drives the REAL cpp
// interpreter through the adapter (like cpp.test.ts) with small programs, then
// asserts the lens's roots/at/pointers/referrers behavior, total-function
// guarantee, and per-version memoization.
import type { ValueNode, ValuesLens } from '~/language-support/contract/values'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { computed, markRaw } from 'vue'
import { Language, Parser } from 'web-tree-sitter'
import { arrowOf } from '~/visualization/values'
import { useCppAdapter } from '../adapter'
import { useCppInterpreter } from '../runtime'

let parser: Parser

beforeAll(async () => {
  await Parser.init()
  const lang = await Language.load('src/languages/cpp/assets/grammar.wasm')
  parser = new Parser()
  parser.setLanguage(lang)
})

function treeOf(source: string) {
  const t = parser.parse(source)!
  return computed(() => markRaw(t))
}

interface Harness {
  cpp: ReturnType<typeof UseCppInterpreter>
  adapter: AdapterHandle
  lens: ValuesLens
}

function makeHarness(source: string): Harness {
  const cpp = useCppInterpreter(treeOf(source))
  const adapter = useCppAdapter(cpp)
  adapter.init()
  expect(adapter.values).not.toBeNull()
  return { cpp, adapter, lens: adapter.values! }
}

/** Step the adapter until the program hits `breakpoint()`, halts, or maxes out. */
function stepToBreakpoint(adapter: AdapterHandle, max = 2000): void {
  for (let i = 0; i < max; i++) {
    if (adapter.state.halted)
      return
    const r = adapter.step()
    if (r.hitBreakpoint || r.done)
      return
  }
}

function rootByName(lens: ValuesLens, name: string): ValueNode | undefined {
  return lens.roots().find(r => r.varName === name)
}

// ── Programs ──────────────────────────────────────────────────────

const PROG_SCALARS = `
struct Mixed {
  char c;
  int n;
  char tag;
};

int main() {
  int x = 42;
  char ch = 66;
  int grid[2][2];
  Mixed m;
  m.c = 65;
  m.n = 7;
  m.tag = 90;
  grid[1][0] = 5;
  breakpoint();
  return 0;
}
`

const PROG_POINTERS = `
struct Node {
  int val;
  /** @arrow-position right @arrow-color #4ade80 @arrow-style horizontal */
  Node *next;
};

int build() {
  Node *a = new Node;
  a->val = 7;
  a->next = nullptr;
  Node *b = new Node;
  b->val = 9;
  b->next = a;
  Node *nullp = nullptr;
  Node *dead = new Node;
  delete dead;
  breakpoint();
  return 0;
}

int main() {
  int m = 5;
  build();
  return 0;
}
`

const PROG_MEMO = `
int main() {
  int x = 42;
  breakpoint();
  x = 43;
  return 0;
}
`

// A file-scope global (`total`) alongside a local and a heap allocation, so
// roots() ordering can be checked across all three scopes.
const PROG_GLOBAL = `
struct Box { int v; };

int total = 7;

int main() {
  int local = 3;
  Box *b = new Box;
  b->v = 9;
  breakpoint();
  return 0;
}
`

// Two plain scalar-pointer locals wired to point at EACH OTHER's own storage
// cell. This interpreter never checks pointee-type compatibility on pointer
// assignment (evaluate.ts's writeValue/processAssignment only care that the
// RHS is shaped like a pointer, never that `p`'s `.to` matches `&q`'s
// pointee) — so a cast-free, cast-unsupported subset is still enough to
// build a genuine two-node cycle made entirely of scalar-pointer
// allocations (as opposed to struct/array roots, which are cycle-safe
// because their pointer FIELDS resolve lazily via children()).
const PROG_POINTER_CYCLE = `
int main() {
  int *p;
  int *q;
  p = &q;
  q = &p;
  breakpoint();
  return 0;
}
`

/** Address of a local variable, read directly off the interpreter (bypasses the lens). */
function envAddress(cpp: Harness['cpp'], name: string): number {
  for (let i = cpp.context.envStack.length - 1; i >= 0; i--) {
    const entry = cpp.context.envStack[i][name]
    if (entry)
      return entry.address
  }
  throw new Error(`envAddress: ${name} not found in envStack`)
}

// ── roots() ───────────────────────────────────────────────────────

describe('cppValuesLens · roots', () => {
  it('orders innermost locals first, in declaration order, all local scope', () => {
    const { adapter, lens } = makeHarness(PROG_SCALARS)
    stepToBreakpoint(adapter)
    const roots = lens.roots()
    expect(roots.map(r => r.varName)).toEqual(['x', 'ch', 'grid', 'm'])
    expect(roots.every(r => r.scope === 'local')).toBe(true)
    expect(roots.map(r => r.kind)).toEqual(['int', 'char', 'array', 'struct'])
  })

  it('lists locals then dimmed caller frames then heap by ascending base', () => {
    const { adapter, lens } = makeHarness(PROG_POINTERS)
    stepToBreakpoint(adapter)
    const roots = lens.roots()

    const locals = roots.filter(r => r.scope === 'local')
    const callers = roots.filter(r => r.scope === 'caller')
    const heap = roots.filter(r => r.scope === 'heap')

    // build()'s locals (the callee) come first.
    expect(locals.map(r => r.varName).sort()).toEqual(['a', 'b', 'dead', 'nullp'])
    // main is the caller frame (dimmed).
    expect(callers.map(r => r.varName)).toEqual(['m'])
    // Two live heap Node structs (dead's was freed) labelled by their type.
    expect(heap).toHaveLength(2)
    expect(heap.every(r => r.label === 'Node' && r.varName === null)).toBe(true)
    // Heap ascending base.
    expect(heap[0].loc.address!).toBeLessThan(heap[1].loc.address!)

    // Ordering across the forest: every local precedes every caller precedes
    // every heap root.
    const kindOrder = roots.map(r => r.scope)
    const firstCaller = kindOrder.indexOf('caller')
    const firstHeap = kindOrder.indexOf('heap')
    expect(kindOrder.lastIndexOf('local')).toBeLessThan(firstCaller)
    expect(firstCaller).toBeLessThan(firstHeap)
  })

  it('excludes sub-allocations (struct fields / array elements) from the forest', () => {
    const { adapter, lens } = makeHarness(PROG_SCALARS)
    stepToBreakpoint(adapter)
    const m = rootByName(lens, 'm')!
    // m's fields live at m.base+offset but are never their own root.
    const rootAddrs = new Set(lens.roots().map(r => r.loc.address))
    for (let i = 1; i < m.size; i++)
      expect(rootAddrs.has(m.loc.address! + i)).toBe(false)
  })

  it('roots are anonymous heap structs labelled by formatType', () => {
    const { adapter, lens } = makeHarness(PROG_POINTERS)
    stepToBreakpoint(adapter)
    const heap = lens.roots().filter(r => r.scope === 'heap')
    expect(heap.every(r => r.typeLabel === 'Node')).toBe(true)
  })

  it('includes file-scope globals ordered after callers and before heap', () => {
    const { adapter, lens } = makeHarness(PROG_GLOBAL)
    stepToBreakpoint(adapter)
    const roots = lens.roots()

    // The global surfaces as a named 'global'-scope root.
    const total = rootByName(lens, 'total')!
    expect(total).toBeDefined()
    expect(total.scope).toBe('global')
    expect(total.varName).toBe('total')
    expect(total.kind).toBe('int')
    expect(total.display).toBe('7')

    // Forest ordering: every local precedes the global, which precedes heap.
    const scopes = roots.map(r => r.scope)
    const lastLocal = scopes.lastIndexOf('local')
    const firstGlobal = scopes.indexOf('global')
    const firstHeap = scopes.indexOf('heap')
    expect(firstGlobal).toBeGreaterThan(-1)
    expect(firstHeap).toBeGreaterThan(-1)
    expect(lastLocal).toBeLessThan(firstGlobal)
    expect(firstGlobal).toBeLessThan(firstHeap)

    // at() resolves the global's byte back to the same node.
    expect(lens.at(total.loc.address!)).toBe(total)
  })
})

// ── at() ──────────────────────────────────────────────────────────

describe('cppValuesLens · at', () => {
  it('resolves a scalar base byte and an interior byte to the same leaf', () => {
    const { adapter, lens } = makeHarness(PROG_SCALARS)
    stepToBreakpoint(adapter)
    const x = rootByName(lens, 'x')!
    const base = lens.at(x.loc.address!)!
    expect(base.kind).toBe('int')
    expect(base.display).toBe('42')
    // Interior byte of the 4-byte int resolves to the same leaf.
    const interior = lens.at(x.loc.address! + 2)!
    expect(interior).toBe(base)
  })

  it('resolves a struct field byte with the field path + label', () => {
    const { adapter, lens } = makeHarness(PROG_SCALARS)
    stepToBreakpoint(adapter)
    const m = rootByName(lens, 'm')!
    const n = lens.at(m.loc.address! + 4)! // field `n` at offset 4
    expect(n.label).toBe('n')
    expect(n.path).toEqual(['n'])
    expect(n.kind).toBe('int')
    expect(n.display).toBe('7')
    expect(n.root).toBe(m)
  })

  it('resolves an array element byte with the [i] path + label', () => {
    const { adapter, lens } = makeHarness(PROG_SCALARS)
    stepToBreakpoint(adapter)
    const grid = rootByName(lens, 'grid')!
    // grid[1][0] lives at base + 1*stride(8) + 0*stride(4).
    const el = lens.at(grid.loc.address! + 8)!
    expect(el.kind).toBe('int')
    expect(el.label).toBe('[0]')
    expect(el.path).toEqual([1, 0])
    expect(el.display).toBe('5')
    expect(el.root).toBe(grid)
  })

  it('resolves a padding byte to a padding node', () => {
    const { adapter, lens } = makeHarness(PROG_SCALARS)
    stepToBreakpoint(adapter)
    const m = rootByName(lens, 'm')!
    // Mixed { char c@0; int n@4 } → bytes 1..3 are inter-field padding.
    const pad = lens.at(m.loc.address! + 1)!
    expect(pad.kind).toBe('padding')
    expect(pad.size).toBe(3)
    expect(pad.display).toBe('')
  })

  it('returns null for an unallocated byte', () => {
    const { adapter, lens } = makeHarness(PROG_SCALARS)
    stepToBreakpoint(adapter)
    // Nothing is allocated in the middle of the arena for a tiny program.
    expect(lens.at(9000)).toBeNull()
  })

  it('returns null for a freed allocation', () => {
    const { adapter, lens } = makeHarness(PROG_POINTERS)
    stepToBreakpoint(adapter)
    const dead = rootByName(lens, 'dead')!
    const freedAddr = dead.pointer!.raw! // address of the delete'd Node
    expect(freedAddr).toBeGreaterThan(0)
    expect(lens.at(freedAddr)).toBeNull()
  })

  it('round-trips at(Loc) via the hex key back to the same node', () => {
    const { adapter, lens } = makeHarness(PROG_SCALARS)
    stepToBreakpoint(adapter)
    const x = rootByName(lens, 'x')!
    const viaNum = lens.at(x.loc.address!)!
    const viaLoc = lens.at(viaNum.loc)!
    expect(viaLoc).toBe(viaNum)
    expect(viaLoc.loc.key).toBe(x.loc.address!.toString(16))
  })
})

// ── pointer nodes + arrowOf ───────────────────────────────────────

describe('cppValuesLens · pointer nodes', () => {
  it('resolves a live pointer to its target + targetRoot', () => {
    const { adapter, lens } = makeHarness(PROG_POINTERS)
    stepToBreakpoint(adapter)
    const b = rootByName(lens, 'b')!
    expect(b.kind).toBe('pointer')
    expect(b.pointer!.isNull).toBe(false)
    const targetRoot = b.pointer!.targetRoot!
    expect(targetRoot).not.toBeNull()
    expect(targetRoot.scope).toBe('heap')
    // The target Loc address equals the raw pointer word.
    expect(b.pointer!.target.address).toBe(b.pointer!.raw)
    // targetRoot contains the target.
    expect(lens.at(b.pointer!.raw!)!.root).toBe(targetRoot)
  })

  it('flags a NULL pointer with isNull + null targetRoot', () => {
    const { adapter, lens } = makeHarness(PROG_POINTERS)
    stepToBreakpoint(adapter)
    const nullp = rootByName(lens, 'nullp')!
    expect(nullp.kind).toBe('pointer')
    expect(nullp.pointer!.isNull).toBe(true)
    expect(nullp.pointer!.raw).toBe(0)
    expect(nullp.pointer!.targetRoot).toBeNull()
    expect(nullp.display).toBe('NULL')
  })

  it('flags a dangling pointer (freed target) with null targetRoot but non-null raw', () => {
    const { adapter, lens } = makeHarness(PROG_POINTERS)
    stepToBreakpoint(adapter)
    const dead = rootByName(lens, 'dead')!
    expect(dead.pointer!.isNull).toBe(false)
    expect(dead.pointer!.raw).toBeGreaterThan(0)
    expect(dead.pointer!.targetRoot).toBeNull() // freed → dangling
  })

  it('reads the struct-field arrow hint from JSDoc', () => {
    const { adapter, lens } = makeHarness(PROG_POINTERS)
    stepToBreakpoint(adapter)
    const heapNode = lens.roots().find(r => r.scope === 'heap')!
    const next = heapNode.children().find(c => c.label === 'next')!
    expect(next.kind).toBe('pointer')
    expect(next.hint).toEqual({ direction: 'right', color: '#4ade80', style: 'horizontal' })
  })

  it('arrowOf produces a Loc-based {source,sourceSize,target} for a live pointer and null for a non-pointer', () => {
    const { adapter, lens } = makeHarness(PROG_POINTERS)
    stepToBreakpoint(adapter)
    const b = rootByName(lens, 'b')!
    expect(arrowOf(b)).toEqual({
      source: b.loc,
      sourceSize: b.size,
      target: b.pointer!.target,
    })
    // Byte producer: the arrow's Locs carry the numeric addresses.
    expect(arrowOf(b)!.source.address).toBe(b.loc.address)
    expect(arrowOf(b)!.target.address).toBe(b.pointer!.raw)
    // A non-pointer node has no arrow.
    const m = rootByName(lens, 'm')! // int in caller frame
    expect(arrowOf(m)).toBeNull()
  })
})

// ── 2D-array capability probe (Task 7) ────────────────────────────
// Grid layout (Task 7/8) does not require nested arrays — cpp demos use a flat
// array + `@viz-layout grid <cols>`. This probe documents whether the cpp
// interpreter + values lens already render a true 2D array as nested arrays.
// If it ever regresses, the grid feature is unaffected (see task-7 brief).

const PROG_2D = `
int main() {
  int m[2][3];
  m[1][2] = 7;
  breakpoint();
  return 0;
}
`

describe('cppValuesLens · 2D array capability probe', () => {
  it('renders int m[2][3] as a root array of 2 array rows of 3 int leaves', () => {
    const { adapter, lens } = makeHarness(PROG_2D)
    stepToBreakpoint(adapter)
    const m = rootByName(lens, 'm')!
    expect(m.kind).toBe('array')
    expect(m.arity).toBe(2)
    const rows = m.children()
    expect(rows.length).toBe(2)
    expect(rows.every(r => r.kind === 'array')).toBe(true)
    expect(rows.every(r => r.arity === 3)).toBe(true)
    const cells = rows[1].children()
    expect(cells.map(c => c.label)).toEqual(['[0]', '[1]', '[2]'])
    expect(cells.every(c => c.kind === 'int')).toBe(true)
    // m[1][2] = 7
    expect(cells[2].display).toBe('7')
    expect(cells[2].path).toEqual([1, 2])
  })
})

// ── @viz-layout grid producer (Task 7) ────────────────────────────
// The comment sits immediately above a declaration INSIDE a function body (the
// demo template's shape). cppValues attaches `layout` to a root ONLY when the
// declared variable is annotated AND the root's kind is 'array'.

const PROG_LAYOUT = `
int main() {
  /** @viz-layout grid 3 */
  int board[9];
  /** @viz-layout grid */
  int flat[4];
  int plain[4];
  /** @viz-layout grid */
  int scalarX;
  breakpoint();
  return 0;
}
`

describe('cppValuesLens · @viz-layout grid', () => {
  it('attaches grid layout with cols to an annotated array root', () => {
    const { adapter, lens } = makeHarness(PROG_LAYOUT)
    stepToBreakpoint(adapter)
    const board = rootByName(lens, 'board')!
    expect(board.kind).toBe('array')
    expect(board.layout).toEqual({ kind: 'grid', cols: 3 })
  })

  it('attaches a bare grid layout (no cols) to an annotated array root', () => {
    const { adapter, lens } = makeHarness(PROG_LAYOUT)
    stepToBreakpoint(adapter)
    const flat = rootByName(lens, 'flat')!
    expect(flat.layout).toEqual({ kind: 'grid' })
  })

  it('keeps the array indices when a flat grid exceeds either dimension', () => {
    const { adapter, lens } = makeHarness(`
      int main() {
        /** @viz-layout grid 1000 */
        int wide[3];
        /** @viz-layout grid 1 */
        int tall[65];
        breakpoint();
      }`)
    stepToBreakpoint(adapter)
    const wide = rootByName(lens, 'wide')!
    const tall = rootByName(lens, 'tall')!
    expect(wide.layout).toBeUndefined()
    expect(tall.layout).toBeUndefined()
    expect(wide.children().map(cell => cell.path)).toEqual([[0], [1], [2]])
    expect(tall.children().at(-1)?.label).toBe('[64]')
  })

  it('leaves unannotated array roots without a layout', () => {
    const { adapter, lens } = makeHarness(PROG_LAYOUT)
    stepToBreakpoint(adapter)
    const plain = rootByName(lens, 'plain')!
    expect(plain.kind).toBe('array')
    expect(plain.layout).toBeUndefined()
  })

  it('ignores a layout annotation on a non-array (scalar) carrier', () => {
    const { adapter, lens } = makeHarness(PROG_LAYOUT)
    stepToBreakpoint(adapter)
    const scalarX = rootByName(lens, 'scalarX')!
    expect(scalarX.kind).toBe('int')
    expect(scalarX.layout).toBeUndefined()
  })

  it('attaches grid layout to an annotated FILE-SCOPE array (global) root', () => {
    const { adapter, lens } = makeHarness(`
/** @viz-layout grid 4 */
int globalGrid[8];

int main() {
  breakpoint();
  return 0;
}
`)
    stepToBreakpoint(adapter)
    const g = rootByName(lens, 'globalGrid')!
    expect(g.scope).toBe('global')
    expect(g.kind).toBe('array')
    expect(g.layout).toEqual({ kind: 'grid', cols: 4 })
  })
})

// ── children() / arity / laziness ─────────────────────────────────

describe('cppValuesLens · children + arity', () => {
  it('interleaves padding children in struct declaration order and matches arity', () => {
    const { adapter, lens } = makeHarness(PROG_SCALARS)
    stepToBreakpoint(adapter)
    const m = rootByName(lens, 'm')!
    const kids = m.children()
    // Mixed { char c@0; <pad 1..3>; int n@4; char tag@8; <tail pad 9..11> }
    expect(kids.map(k => k.kind)).toEqual(['char', 'padding', 'int', 'char', 'padding'])
    expect(kids.map(k => k.label)).toEqual(['c', 'padding', 'n', 'tag', 'padding'])
    expect(m.arity).toBe(kids.length)
    expect(m.arity).toBe(5)
  })

  it('lists array elements ascending with cheap exact arity', () => {
    const { adapter, lens } = makeHarness(PROG_SCALARS)
    stepToBreakpoint(adapter)
    const grid = rootByName(lens, 'grid')!
    expect(grid.arity).toBe(2)
    const kids = grid.children()
    expect(kids.map(k => k.label)).toEqual(['[0]', '[1]'])
    expect(kids.every(k => k.kind === 'array')).toBe(true)
    // Inner arrays hold two ints each.
    expect(kids[0].children().map(k => k.label)).toEqual(['[0]', '[1]'])
    expect(kids[0].children()[1].path).toEqual([0, 1])
  })

  it('leaves scalar/pointer leaves childless', () => {
    const { adapter, lens } = makeHarness(PROG_SCALARS)
    stepToBreakpoint(adapter)
    const x = rootByName(lens, 'x')!
    expect(x.arity).toBe(0)
    expect(x.children()).toEqual([])
  })

  it('materializes children lazily — a sibling is not expanded until asked', () => {
    const { cpp, adapter, lens } = makeHarness(PROG_POINTERS)
    stepToBreakpoint(adapter)
    const spy = vi.spyOn(cpp.context.memory, 'readScalar')
    const heap = lens.roots().filter(r => r.scope === 'heap')
    expect(heap.length).toBe(2)
    // roots() built the heap struct roots but not their fields.
    const before = spy.mock.calls.length
    heap[0].children() // reads node0's val + next
    const afterFirst = spy.mock.calls.length
    expect(afterFirst).toBeGreaterThan(before)
    // The sibling's fields are still unmaterialized until we ask.
    heap[1].children()
    expect(spy.mock.calls.length).toBeGreaterThan(afterFirst)
    spy.mockRestore()
  })

  it('descendants() is pre-order and excludes self; pointers are never children', () => {
    const { adapter, lens } = makeHarness(PROG_POINTERS)
    stepToBreakpoint(adapter)
    const heapNode = lens.roots().find(r => r.scope === 'heap')!
    const desc = [...heapNode.descendants()]
    // Node { int val; Node* next } → two direct descendants, both leaves.
    expect(desc.map(d => d.label)).toEqual(['val', 'next'])
    expect(desc).not.toContain(heapNode)
    // The pointer's target is NOT among the descendants (containment).
    const next = desc.find(d => d.label === 'next')!
    if (next.pointer?.targetRoot)
      expect(desc).not.toContain(next.pointer.targetRoot)
  })
})

// ── pointers() + referrersOf() ────────────────────────────────────

describe('cppValuesLens · pointers + referrers', () => {
  it('enumerates every non-null pointer edge with dangling flags', () => {
    const { adapter, lens } = makeHarness(PROG_POINTERS)
    stepToBreakpoint(adapter)
    const edges = lens.pointers()
    // Expected non-null edges: a→Node1, b→Node2, dead→freed (dangling),
    // Node2.next→Node1. NULL pointers (a->next, nullp) produce no edge.
    expect(edges).toHaveLength(4)
    const danglers = edges.filter(e => e.dangling)
    expect(danglers).toHaveLength(1)
    expect(danglers[0].from.varName).toBe('dead')
    // No edge is a NULL pointer.
    expect(edges.every(e => !e.from.pointer!.isNull)).toBe(true)
    // Every edge's `to` matches its source node's resolved target.
    for (const e of edges)
      expect(e.to.address).toBe(e.from.pointer!.raw)
  })

  it('referrersOf returns every pointer whose target root contains the query', () => {
    const { adapter, lens } = makeHarness(PROG_POINTERS)
    stepToBreakpoint(adapter)
    const a = rootByName(lens, 'a')!
    const node1Addr = a.pointer!.raw! // the heap Node `a` points at
    const node1Root = lens.at(node1Addr)!.root

    const referrers = lens.referrersOf(node1Addr)
    // `a` (the stack var) and Node2.next both point at Node1.
    expect(referrers.length).toBe(2)
    expect(referrers.every(r => r.pointer!.targetRoot === node1Root)).toBe(true)
    expect(referrers.some(r => r.varName === 'a')).toBe(true)
  })

  it('referrersOf is empty for an unreferenced location', () => {
    const { adapter, lens } = makeHarness(PROG_SCALARS)
    stepToBreakpoint(adapter)
    const x = rootByName(lens, 'x')!
    expect(lens.referrersOf(x.loc.address!)).toEqual([])
  })
})

// ── total-function guarantee ──────────────────────────────────────

describe('cppValuesLens · total functions', () => {
  it('never throws across a broad address sweep + enumeration', () => {
    const { adapter, lens } = makeHarness(PROG_POINTERS)
    stepToBreakpoint(adapter)
    expect(() => {
      lens.roots()
      lens.pointers()
      for (let addr = -8; addr < 16500; addr += 1) {
        lens.at(addr)
        lens.referrersOf(addr)
      }
      // Walk every node's fields — resolution must never throw.
      for (const root of lens.roots()) {
        for (const node of [root, ...root.descendants()]) {
          void node.display
          void node.scalar
          void node.pointer
          void node.arity
          node.children()
        }
      }
    }).not.toThrow()
  })

  it('at() on address 0 (NULL sentinel) is null, not a throw', () => {
    const { adapter, lens } = makeHarness(PROG_POINTERS)
    stepToBreakpoint(adapter)
    expect(lens.at(0)).toBeNull()
  })
})

// ── memoization ───────────────────────────────────────────────────

describe('cppValuesLens · memoization', () => {
  it('returns the same node identity for repeated at() within a version', () => {
    const { adapter, lens } = makeHarness(PROG_MEMO)
    stepToBreakpoint(adapter)
    const x = rootByName(lens, 'x')!
    const a1 = lens.at(x.loc.address!)
    const a2 = lens.at(x.loc.address!)
    expect(a1).toBe(a2)
    // roots array is memoized too.
    expect(lens.roots()).toBe(lens.roots())
    expect(lens.pointers()).toBe(lens.pointers())
  })

  it('mints new node identity after a step (version bump invalidates the cache)', () => {
    const { adapter, lens } = makeHarness(PROG_MEMO)
    stepToBreakpoint(adapter)
    const x = rootByName(lens, 'x')!
    const addr = x.loc.address!
    const before = lens.at(addr)!
    expect(before.display).toBe('42')
    // Fine-grained stepping: advance until the `x = 43` assignment lands.
    for (let i = 0; i < 20 && lens.at(addr)?.display !== '43'; i++)
      adapter.step()
    const after = lens.at(addr)
    expect(after).not.toBeNull()
    expect(after).not.toBe(before) // version bump minted a fresh node
    expect(after!.display).toBe('43')
  })
})

// ── pointer cycles (total-function regression) ────────────────────
//
// buildNode resolved a pointer's targetRoot EAGERLY (during construction),
// but rootNode only writes rootCache AFTER buildNode returns. A chain made
// entirely of scalar-pointer allocations that loops back on itself recursed
// unboundedly: buildNode(A) called rootNode(B) before A was cached, and if
// B pointed back at A, buildNode(B) called rootNode(A) while A's cache
// entry still didn't exist. Struct/array roots never hit this because their
// pointer FIELDS resolve lazily via children(), which only ever runs after
// the enclosing root has already returned from rootNode (and is therefore
// cached).
//
// Confirmed (pre-fix) failure mode: the recursion doesn't reliably surface
// as an uncaught RangeError — resolvePointer's `catch { return null }`
// around the memory read can itself swallow a stack-overflow triggered deep
// in that read, so the eager version sometimes unwinds "successfully" but
// hands back a SECOND, non-canonical node for one side of the cycle instead
// of the one actually sitting in rootCache. Asserting on node IDENTITY
// (below), not just "doesn't throw", is what catches that.

describe('cppValuesLens · pointer cycles (total-function regression)', () => {
  it('resolves a mutual scalar-pointer cycle without recursing unboundedly', () => {
    const { cpp, adapter, lens } = makeHarness(PROG_POINTER_CYCLE)
    stepToBreakpoint(adapter)
    const addrP = envAddress(cpp, 'p')
    const addrQ = envAddress(cpp, 'q')

    // First lens touch is at() on the cyclic pair itself — pre-fix this
    // recurses hundreds of frames deep resolving each side's targetRoot.
    expect(() => {
      const p = lens.at(addrP)!
      expect(p.kind).toBe('pointer')
      const q = p.pointer!.targetRoot!
      expect(q).not.toBeNull()
      expect(q.loc.address).toBe(addrQ)

      // Walking back around the cycle must resolve to the SAME node
      // identity, not a stub or a re-built copy.
      const pBack = q.pointer!.targetRoot!
      expect(pBack).not.toBeNull()
      expect(pBack).toBe(p)

      // Total-function sweep across the cyclic pair (and the rest of the
      // forest) must still hold — including explicitly touching
      // targetRoot, which is the property that used to blow the stack.
      lens.roots()
      lens.pointers()
      lens.referrersOf(addrP)
      lens.referrersOf(addrQ)
      for (const root of lens.roots()) {
        for (const node of [root, ...root.descendants()]) {
          void node.display
          void node.pointer?.targetRoot
        }
      }
    }).not.toThrow()
  })
})

// ── reset invalidation ─────────────────────────────────────────────

describe('cppValuesLens · reset invalidation', () => {
  it('does not serve stale node identity across reset()', () => {
    const { adapter, lens } = makeHarness(PROG_MEMO)
    stepToBreakpoint(adapter)
    const x = rootByName(lens, 'x')!
    const addr = x.loc.address!
    const before = lens.at(addr)!
    expect(before.display).toBe('42')

    adapter.reset()
    // Everything is torn down (allocations cleared) — the stale node must
    // not be served, and the address no longer resolves to anything live.
    expect(lens.at(addr)).toBeNull()

    adapter.init()
    stepToBreakpoint(adapter)
    // Same program, same deterministic stack layout ⇒ same address, but a
    // freshly-built node: previously-obtained identity is never reused.
    const after = lens.at(addr)
    expect(after).not.toBeNull()
    expect(after).not.toBe(before)
    expect(after!.display).toBe('42')
  })
})

describe('language-neutral root display hints', () => {
  it('exposes struct anchor and spacing on the value itself', () => {
    const { adapter, lens } = makeHarness(`
      /** @arrow-anchor center @arrow-size 75 */
      struct Node { int value; Node *next; };
      int main() { Node n; breakpoint(); return 0; }
    `)
    stepToBreakpoint(adapter)
    expect(rootByName(lens, 'n')?.displayHint).toEqual({ arrowAnchor: 'center', arrowSize: 75 })
  })
})
