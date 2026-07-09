// test/adapters/symbols-cpp.test.ts
//
// Contract tests for the cpp symbols lens (design §2.1). Drives the REAL cpp
// interpreter through the adapter (same harness style as values-cpp.test.ts)
// with small programs, then asserts nameAt/addrOf against the "in scope"
// rule: current frame (innermost first) + globals, caller frames excluded.
import type { AdapterHandle, SymbolsLens } from '../../src/composables/adapters/types'
import type { ValueNode, ValuesLens } from '../../src/composables/adapters/values'
import type { useCppInterpreter as UseCppInterpreter } from '../../src/composables/useCppInterpreter'
import { beforeAll, describe, expect, it } from 'vitest'
import { computed, markRaw } from 'vue'
import { Language, Parser } from 'web-tree-sitter'
import { useCppAdapter } from '../../src/composables/adapters/cpp'
import { useCppInterpreter } from '../../src/composables/useCppInterpreter'

let parser: Parser

beforeAll(async () => {
  await Parser.init()
  const lang = await Language.load('public/tree-sitter-cpp.wasm')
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
  symbols: SymbolsLens
  values: ValuesLens
}

function makeHarness(source: string): Harness {
  const cpp = useCppInterpreter(treeOf(source))
  const adapter = useCppAdapter(cpp)
  adapter.init()
  expect(adapter.symbols).not.toBeNull()
  expect(adapter.values).not.toBeNull()
  return { cpp, adapter, symbols: adapter.symbols!, values: adapter.values! }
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

/**
 * Address of a root by varName, read off the (separately contract-tested)
 *  values lens — avoids re-deriving an envStack/callStack walk here. When a
 *  name is ambiguous (shadowing), returns the FIRST match — roots() is
 *  innermost-first, so this is the innermost/current-scope one.
 */
function rootAddr(values: ValuesLens, name: string): number {
  const root = values.roots().find(r => r.varName === name)
  if (!root || root.loc.address == null)
    throw new Error(`rootAddr: ${name} not found among roots()`)
  return root.loc.address
}

function rootScope(values: ValuesLens, name: string): ValueNode['scope'] {
  return values.roots().find(r => r.varName === name)?.scope
}

// ── Programs ──────────────────────────────────────────────────────

// A 1-byte `char` followed by a 4-byte-aligned `int`: `reserveStack`
// (memory.ts) calls `alignUp` on the stack pointer before the int's
// allocation, bumping its base past the char's single byte to the next
// multiple of 4 and leaving a 2-byte gap nobody owns — a deterministic
// "address between two declared variables" without relying on scanning
// unallocated arena space far away from anything.
const PROG_GAP = `
int main() {
  char c = 1;
  int x = 42;
  breakpoint();
  return 0;
}
`

// A nested block re-declares \`x\`. Legal because the interpreter's
// redeclaration check (evaluate.ts's \`declaration\` case) only looks at the
// TOP envStack frame, not the whole stack — so the outer \`x\` stays alive
// (just shadowed by name) for as long as the inner block is active, and both
// are simultaneously live roots when breakpoint() fires inside the block.
const PROG_SHADOW = `
int main() {
  int x = 1;
  {
    int x = 2;
    breakpoint();
  }
  return 0;
}
`

// helper()'s local \`y\` is in scope at the breakpoint; main()'s \`m\` is a
// caller-frame variable — still a LIVE allocation (values.roots() reports
// it, dimmed, per design §3), but out of scope for naming.
const PROG_CALLER = `
int helper() {
  int y = 10;
  breakpoint();
  return y;
}
int main() {
  int m = 5;
  helper();
  return 0;
}
`

// File-scope global, no shadowing.
const PROG_GLOBAL_PLAIN = `
int total = 7;
int main() {
  int local = 3;
  breakpoint();
  return 0;
}
`

// A local re-declares the global's name — "innermost, then globalEnv" ought
// to prefer the local, extending the shadowing rule across the envStack /
// globalEnv fork (not just nested envStack frames).
const PROG_GLOBAL_SHADOW = `
int total = 7;
int main() {
  int total = 3;
  breakpoint();
  return 0;
}
`

// ── nameAt: base / interior / gap / unallocated ────────────────────

describe('cppSymbolsLens · nameAt', () => {
  it('resolves the base byte with offset 0', () => {
    const { adapter, symbols, values } = makeHarness(PROG_GAP)
    stepToBreakpoint(adapter)
    const xAddr = rootAddr(values, 'x')
    expect(symbols.nameAt(xAddr)).toEqual({ name: 'x', offset: 0 })
  })

  it('resolves an interior byte with the correct positive offset', () => {
    const { adapter, symbols, values } = makeHarness(PROG_GAP)
    stepToBreakpoint(adapter)
    const xAddr = rootAddr(values, 'x')
    // x is a 4-byte int — byte 2 is interior.
    expect(symbols.nameAt(xAddr + 2)).toEqual({ name: 'x', offset: 2 })
  })

  it('returns null for a byte that falls between two variables (alignment gap)', () => {
    const { adapter, symbols, values } = makeHarness(PROG_GAP)
    stepToBreakpoint(adapter)
    const cAddr = rootAddr(values, 'c')
    const xAddr = rootAddr(values, 'x')
    // Precondition: alignUp actually left a gap (documents the setup rather
    // than assuming fixed literal addresses across interpreter changes).
    expect(xAddr).toBeGreaterThan(cAddr + 1)
    expect(symbols.nameAt(cAddr + 1)).toBeNull()
  })

  it('returns null for an address with no live allocation at all', () => {
    const { adapter, symbols } = makeHarness(PROG_GAP)
    stepToBreakpoint(adapter)
    expect(symbols.nameAt(9000)).toBeNull()
  })
})

// ── shadowing: innermost wins ───────────────────────────────────────

describe('cppSymbolsLens · shadowing', () => {
  it('addrOf resolves to the innermost (nested-block) x, not the outer one', () => {
    const { adapter, symbols, values } = makeHarness(PROG_SHADOW)
    stepToBreakpoint(adapter)
    const xs = values.roots().filter(r => r.varName === 'x')
    expect(xs).toHaveLength(2) // outer + inner both still live, unmerged
    const innerAddr = rootAddr(values, 'x') // roots() is innermost-first
    expect(symbols.addrOf('x')).toBe(innerAddr)
  })

  it('nameAt still resolves EITHER address to "x" — the ambiguity is only in name search, not address lookup', () => {
    const { adapter, symbols, values } = makeHarness(PROG_SHADOW)
    stepToBreakpoint(adapter)
    const [innerAddr, outerAddr] = values.roots()
      .filter(r => r.varName === 'x')
      .map(r => r.loc.address!)
    expect(innerAddr).not.toBe(outerAddr)
    expect(symbols.nameAt(innerAddr)).toEqual({ name: 'x', offset: 0 })
    expect(symbols.nameAt(outerAddr)).toEqual({ name: 'x', offset: 0 })
  })
})

// ── caller-frame exclusion ───────────────────────────────────────────

describe('cppSymbolsLens · caller-frame exclusion', () => {
  it('nameAt excludes a caller-frame variable but includes the current frame\'s', () => {
    const { adapter, symbols, values } = makeHarness(PROG_CALLER)
    stepToBreakpoint(adapter)
    // Sanity on the premise: `m` really is a live caller-scope root (still
    // shown, dimmed, by the DS view) while `y` is local to the paused frame.
    expect(rootScope(values, 'm')).toBe('caller')
    expect(rootScope(values, 'y')).toBe('local')

    const mAddr = rootAddr(values, 'm')
    const yAddr = rootAddr(values, 'y')
    expect(symbols.nameAt(mAddr)).toBeNull()
    expect(symbols.nameAt(yAddr)).toEqual({ name: 'y', offset: 0 })
  })

  it('addrOf does not find a caller-frame name but does find the current frame\'s', () => {
    const { adapter, symbols, values } = makeHarness(PROG_CALLER)
    stepToBreakpoint(adapter)
    expect(symbols.addrOf('m')).toBeNull()
    expect(symbols.addrOf('y')).toBe(rootAddr(values, 'y'))
  })
})

// ── globals: reachable, but a same-named local still wins ───────────

describe('cppSymbolsLens · globals', () => {
  it('nameAt/addrOf reach an unshadowed global', () => {
    const { adapter, symbols, values } = makeHarness(PROG_GLOBAL_PLAIN)
    stepToBreakpoint(adapter)
    expect(rootScope(values, 'total')).toBe('global')
    const totalAddr = rootAddr(values, 'total')
    expect(symbols.addrOf('total')).toBe(totalAddr)
    expect(symbols.nameAt(totalAddr)).toEqual({ name: 'total', offset: 0 })
  })

  it('a local of the same name shadows the global (innermost-first, then globalEnv)', () => {
    const { adapter, symbols, values } = makeHarness(PROG_GLOBAL_SHADOW)
    stepToBreakpoint(adapter)
    const local = values.roots().find(r => r.varName === 'total' && r.scope === 'local')!
    const global = values.roots().find(r => r.varName === 'total' && r.scope === 'global')!
    expect(local.loc.address).not.toBe(global.loc.address)
    expect(symbols.addrOf('total')).toBe(local.loc.address)
    // The global is still independently nameable at its own address.
    expect(symbols.nameAt(global.loc.address!)).toEqual({ name: 'total', offset: 0 })
  })
})

// ── addrOf: hit + miss ───────────────────────────────────────────────

describe('cppSymbolsLens · addrOf', () => {
  it('hits a declared variable and misses an unknown name', () => {
    const { adapter, symbols, values } = makeHarness(PROG_GAP)
    stepToBreakpoint(adapter)
    expect(symbols.addrOf('x')).toBe(rootAddr(values, 'x'))
    expect(symbols.addrOf('does_not_exist')).toBeNull()
  })
})

// ── total-function guarantee ────────────────────────────────────────

describe('cppSymbolsLens · total functions', () => {
  it('never throws across a broad address sweep + name misses', () => {
    const { adapter, symbols } = makeHarness(PROG_CALLER)
    stepToBreakpoint(adapter)
    expect(() => {
      for (let addr = -8; addr < 16500; addr += 37)
        symbols.nameAt(addr)
      for (const name of ['', 'x', 'nope', 'm', 'y', '__proto__'])
        symbols.addrOf(name)
    }).not.toThrow()
  })
})
