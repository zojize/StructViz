// test/adapters/cpp.test.ts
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

describe('cppAdapter', () => {
  it('reports id, contract version, and capability lenses', () => {
    const tree = treeOf('')
    const cpp = useCppInterpreter(tree)
    const adapter = useCppAdapter(cpp)
    expect(adapter.id).toBe('cpp')
    expect(adapter.contractVersion).toBe(2)
    // cpp exposes a byte memory lens with switchable endianness; no register
    // file, no disassembly, and (until Tasks 3/5) no values/symbols.
    expect(adapter.memory).not.toBeNull()
    expect(adapter.memory!.endianness).toBe('switchable')
    expect(adapter.registers).toBeNull()
    expect(adapter.disassembly).toBeNull()
    expect(adapter.symbols).toBeNull()
  })

  it('starts halted before init', () => {
    const tree = treeOf('')
    const cpp = useCppInterpreter(tree)
    const adapter = useCppAdapter(cpp)
    expect(adapter.state.halted).toBe(true)
  })

  it('init + step on a trivial program advances state', () => {
    const tree = treeOf(`int main() { int x = 5; return 0; }`)
    const cpp = useCppInterpreter(tree)
    const adapter = useCppAdapter(cpp)
    adapter.init()
    expect(adapter.state.halted).toBe(false)
    const v0 = adapter.version.value
    adapter.step()
    expect(adapter.version.value).toBeGreaterThan(v0)
    expect(adapter.state.currentLocation).not.toBeNull()
  })

  it('emits a step event on each step', () => {
    const tree = treeOf(`int main() { int x = 5; return 0; }`)
    const cpp = useCppInterpreter(tree)
    const adapter = useCppAdapter(cpp)
    adapter.init()
    const beforeLen = adapter.recentEvents.value.length
    adapter.step()
    const afterLen = adapter.recentEvents.value.length
    expect(afterLen).toBeGreaterThan(beforeLen)
    expect(adapter.recentEvents.value.some(e => e.kind === 'step')).toBe(true)
  })

  it('emits a halt event when program completes', () => {
    const tree = treeOf(`int main() { return 0; }`)
    const cpp = useCppInterpreter(tree)
    const adapter = useCppAdapter(cpp)
    adapter.init()
    let n = 0
    while (!adapter.state.halted && n < 200) {
      adapter.step()
      n++
    }
    expect(adapter.state.halted).toBe(true)
    expect(adapter.recentEvents.value.some(e => e.kind === 'halt')).toBe(true)
  })

  it('exposes a values lens that resolves live allocations', () => {
    const tree = treeOf(`int main() { int x = 5; breakpoint(); return 0; }`)
    const cpp = useCppInterpreter(tree)
    const adapter = useCppAdapter(cpp)
    adapter.init()
    expect(adapter.values).not.toBeNull()
    let n = 0
    while (!adapter.values!.roots().some(r => r.varName === 'x') && n < 20) {
      adapter.step()
      n++
    }
    const x = adapter.values!.roots().find(r => r.varName === 'x')
    expect(x).toBeDefined()
    // at() on the variable's byte resolves back to its owning root.
    expect(adapter.values!.at(x!.loc.address!)!.root).toBe(x)
  })

  it('reset returns to halted with empty event log', () => {
    const tree = treeOf(`int main() { int x = 5; return 0; }`)
    const cpp = useCppInterpreter(tree)
    const adapter = useCppAdapter(cpp)
    adapter.init()
    adapter.step()
    expect(adapter.recentEvents.value.length).toBeGreaterThan(0)
    adapter.reset()
    expect(adapter.state.halted).toBe(true)
    expect(adapter.recentEvents.value.length).toBe(0)
  })

  it('exposes pc=null and no register lens (no register file)', () => {
    const tree = treeOf('')
    const cpp = useCppInterpreter(tree)
    const adapter = useCppAdapter(cpp)
    expect(adapter.state.pc).toBeNull()
    expect(adapter.registers).toBeNull()
  })
})
