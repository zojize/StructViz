// test/adapters/cpp.test.ts
import { beforeAll, describe, expect, it } from 'vitest'
import { computed, markRaw, shallowRef } from 'vue'
import { Language, Parser } from 'web-tree-sitter'
import { useCppAdapter } from '../adapter'
import { useCppInterpreter } from '../runtime'
import { createCppSource } from '../source'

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

describe('cppAdapter', () => {
  it('reports id, contract version, and capability lenses', () => {
    const tree = treeOf('')
    const cpp = useCppInterpreter(tree)
    const adapter = useCppAdapter(cpp)
    expect(adapter.id).toBe('cpp')
    expect(adapter.contractVersion).toBe(3)
    // cpp exposes a byte memory lens with switchable endianness, a values
    // lens (Task 3), and a symbols lens (Task 5); no register file, no
    // disassembly (cpp isn't a register machine).
    expect(adapter.memory).not.toBeNull()
    expect(adapter.memory!.endianness).toBe('switchable')
    expect(adapter.registers).toBeNull()
    expect(adapter.disassembly).toBeNull()
    expect(adapter.values).not.toBeNull()
    expect(adapter.symbols).not.toBeNull()
  })

  it('starts halted before init', () => {
    const tree = treeOf('')
    const cpp = useCppInterpreter(tree)
    const adapter = useCppAdapter(cpp)
    expect(adapter.state.halted).toBe(true)
  })

  it.for([
    { body: 'int x = ;\n  int y = ;', message: `Syntax error near '='`, column: 9, length: 1 },
    { body: 'int n = 5\n  return n;', message: `Expected ';'`, column: 12, length: 0 },
    { body: 'foo( ;', message: `Expected ')'`, column: 7, length: 0 },
  ])('stops before global initialization at the first syntax error in $body', ({ body, message, column, length }, { onTestFinished }) => {
    const tree = parser.parse(`int printed = printf("ran");\nint main() {\n  ${body}\n}`)!
    const cpp = useCppInterpreter(tree)
    const adapter = useCppAdapter(cpp)
    const source = createCppSource(adapter, cpp)
    onTestFinished(() => {
      adapter.dispose()
      tree.delete()
    })
    adapter.init()
    const at = { line: 3, column, length }
    expect(adapter.state.error).toEqual({ kind: 'parse', message, at })
    expect(adapter.state.currentLocation).toEqual(at)
    expect(source.errorRange(at)).toEqual({ startLine: 3, startColumn: column, endLine: 3, endColumn: column + length })
    expect(adapter.state.halted).toBe(true)
    expect(adapter.step().done).toBe(true)
    expect(adapter.history!.position).toBe(0)
    expect(adapter.state.stdout).toBe('')
    expect(adapter.values!.roots()).toEqual([])
    expect(adapter.recentEvents.value).toEqual([{ seq: 0, kind: 'error', errorKind: 'parse', message, at }])
  })

  it('clears a missing main diagnostic when the program is corrected', ({ onTestFinished }) => {
    const missing = parser.parse('int n = 1;')!
    const fixed = parser.parse('int main() { return 0; }')!
    const tree = shallowRef(missing)
    const adapter = useCppAdapter(useCppInterpreter(tree))
    onTestFinished(() => {
      adapter.dispose()
      missing.delete()
      fixed.delete()
    })
    adapter.init()
    expect(adapter.state.error).toMatchObject({ kind: 'parse', message: expect.stringContaining('main') })
    tree.value = fixed
    adapter.init()
    expect(adapter.state.error).toBeNull()
    expect(adapter.state.currentLocation).toBeNull()
    expect(adapter.recentEvents.value).toEqual([{ seq: 0, kind: 'step', at: null }])
    expect(adapter.step().done).toBe(false)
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

  it('publishes the live output and only the new text for each printing step', () => {
    const cpp = useCppInterpreter(treeOf(String.raw`int main() {
      int x = 5;
      cout << "x = " << x << endl;
      printf("");
      printf("%d%%\n", 50);
    }`))
    const adapter = useCppAdapter(cpp)
    const output = computed(() => adapter.state.stdout)
    adapter.init()
    expect(output.value).toBe('')
    adapter.step()
    adapter.step()
    expect(output.value).toBe('x = 5\n')
    expect(adapter.lastStep.value.reads).toContainEqual({ kind: 'byte', address: adapter.symbols!.addrOf('x'), length: 4 })
    adapter.step()
    adapter.step()
    expect(output.value).toBe('x = 5\n50%\n')
    expect(adapter.step().done).toBe(true)
    expect(adapter.state.error).toBeNull()
    const events = adapter.recentEvents.value
    expect(events.filter(e => e.kind === 'stdout')).toMatchObject([
      { text: 'x = 5\n', at: { line: 3 } },
      { text: '50%\n', at: { line: 5 } },
    ])
    expect(events.map(e => e.seq)).toEqual(events.map((_, i) => i))
    expect(events.map(e => e.kind)).toEqual(['step', 'step', 'stdout', 'step', 'step', 'stdout', 'step', 'step', 'halt'])
    expect(adapter.history!.position).toBe(5)
    adapter.reset()
    expect(output.value).toBe('')
    expect(adapter.recentEvents.value).toEqual([])
  })

  it('keeps text inserted before a later operand fails in the same step', () => {
    const cpp = useCppInterpreter(treeOf('int main() { int *p = nullptr; cout << "before" << *p; }'))
    const adapter = useCppAdapter(cpp)
    adapter.init()
    adapter.step()
    expect(adapter.step().done).toBe(true)
    expect(adapter.state.stdout).toBe('before')
    expect(adapter.recentEvents.value.slice(-2)).toMatchObject([
      { kind: 'stdout', text: 'before' },
      { kind: 'error' },
    ])
  })

  it.for([
    { code: 'static int n = 0;', token: 'static', kind: 'unsupported' },
    { code: 'const int n = 1;', token: 'const', kind: 'unsupported' },
    { code: 'int n[2.5];', token: '2.5', kind: 'runtime' },
    { code: 'char n[2] = ("hi");', token: '"hi"', kind: 'runtime' },
    { code: 'int n = 7 / 0.0;', token: '7 / 0.0', kind: 'runtime' },
    { code: 'char c = 0.0 / 0.0;', token: '0.0 / 0.0', kind: 'runtime' },
    { code: 'int f(char c) { return c; } int n = f(1 / 0.0);', token: '1 / 0.0', kind: 'runtime' },
    { code: 'int f() { return -1 / 0.0; } int n = f();', token: 'return -1 / 0.0;', kind: 'runtime' },
  ])('locates a rejected global declaration before reserving storage for $code', ({ code, token, kind }, { onTestFinished }) => {
    const tree = parser.parse(`${code}\nint main() {}`)!
    const cpp = useCppInterpreter(tree)
    const adapter = useCppAdapter(cpp)
    onTestFinished(() => {
      adapter.dispose()
      tree.delete()
    })
    adapter.init()
    const at = { line: 1, column: code.indexOf(token) + 1, length: token.length }
    expect(adapter.state.error).toMatchObject({ kind, at })
    expect(adapter.recentEvents.value).toMatchObject([{ kind: 'error', errorKind: kind, at }])
    expect(adapter.values!.roots()).toEqual([])
    expect(cpp.context.memory.space.stackTop).toBe(1)
  })

  it('reports a zero divisor in a global initializer as a runtime error', () => {
    const cpp = useCppInterpreter(treeOf('int x = 5 / (1 - 1);\nint main() {}'))
    const adapter = useCppAdapter(cpp)
    adapter.init()
    const at = { line: 1, column: 9, length: 11 }
    expect(adapter.state.error).toEqual({ kind: 'runtime', message: 'Integer division by zero', at })
    expect(adapter.state.halted).toBe(true)
    expect(adapter.symbols!.addrOf('x')).toBeNull()
    expect(adapter.recentEvents.value).toMatchObject([{ kind: 'error', errorKind: 'runtime', at }])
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

  it('memory.isByteDead tracks freed allocations: freed byte true, live byte false, never-allocated false, cleared on reset', () => {
    const tree = treeOf(`
      int main() {
        int *a = new int;
        int *b = new int;
        *a = 1;
        *b = 2;
        delete a;
        breakpoint();
        return 0;
      }
    `)
    const cpp = useCppInterpreter(tree)
    const adapter = useCppAdapter(cpp)
    adapter.init()
    expect(adapter.memory).not.toBeNull()

    let n = 0
    while (!adapter.state.halted && n < 200) {
      const r = adapter.step()
      n++
      if (r.hitBreakpoint || r.done)
        break
    }

    // `a`/`b` are still in scope (breakpoint() is reached before main
    // returns) — their raw pointee addresses come off the values lens,
    // which is unaffected by (and independent of) isByteDead.
    const a = adapter.values!.roots().find(r => r.varName === 'a')
    const b = adapter.values!.roots().find(r => r.varName === 'b')
    const freedAddr = a?.pointer?.raw
    const liveAddr = b?.pointer?.raw
    expect(freedAddr).toEqual(expect.any(Number))
    expect(liveAddr).toEqual(expect.any(Number))

    expect(adapter.memory!.isByteDead(freedAddr!)).toBe(true)
    expect(adapter.memory!.isByteDead(liveAddr!)).toBe(false)
    // Far from both tiny allocations this program makes (one stack pointer
    // slot each for a/b, one heap int each) — never touched by anything.
    expect(adapter.memory!.isByteDead(8000)).toBe(false)

    adapter.reset()
    expect(adapter.memory!.isByteDead(freedAddr!)).toBe(false)
  })
})
