import type { EffectTarget } from '~/language-support/contract/effects'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { effectScope, shallowRef } from 'vue'
import { Language, Parser } from 'web-tree-sitter'
import { useJsAdapter } from '../adapter'

let parser: Parser
beforeAll(async () => {
  await Parser.init()
  parser = new Parser()
  parser.setLanguage(await Language.load('src/languages/javascript/assets/grammar.wasm'))
})
afterAll(() => parser.delete())

function names(targets: readonly EffectTarget[]) {
  return targets.map(t => t.kind === 'value' ? [t.loc.key, ...t.path ?? []] : t.kind)
}

function program(source: string) {
  const code = shallowRef(source)
  const tree = shallowRef(parser.parse(source)!)
  const scope = effectScope()
  const adapter = scope.run(() => useJsAdapter(code, tree))!
  adapter.init()
  const effects = () => {
    const { reads, writes } = adapter.source!.statement()
    return { reads: names(reads), writes: names(writes) }
  }
  const step = () => {
    adapter.step()
    return effects()
  }
  const dispose = () => {
    adapter.dispose()
    scope.stop()
    tree.value.delete()
  }
  return { adapter, step, effects, dispose }
}

describe('source diagnostics', () => {
  it.for([
    { value: '{ toString: 0 }', message: 'Cannot convert object to primitive value' },
    { value: '[1, 2]', message: 'Invalid array length' },
  ])('points to the assigned value when $value cannot be used as a length', ({ value, message }, { onTestFinished }) => {
    const p = program(`const bad = ${value}; const a = [1]; a.length =\n  bad;`)
    onTestFinished(p.dispose)
    p.step()
    p.step()
    p.step()
    const at = { line: 2, column: 3, length: 3 }
    expect(p.adapter.state.error).toMatchObject({ message, at })
    expect(p.adapter.source!.errorRange(at)).toEqual({ startLine: 2, startColumn: 3, endLine: 2, endColumn: 6 })
    expect(p.adapter.lastStep.value.writes).toEqual([])
  })

  it.for([
    { code: 'let x = ;', line: 1, column: 7, length: 1 },
    { code: 'let = 1;', line: 1, column: 1, length: 3 },
    { code: 'console.log(1);\nif (false) 0_1;', line: 2, column: 12, length: 3 },
    { code: 'let o = { 01_2: 3 };', line: 1, column: 11, length: 4 },
    { code: 'console.log(01e-1_0);', line: 1, column: 13, length: 7 },
    { code: 'console.log(08.0_5);', line: 1, column: 13, length: 6 },
    { code: 'let o = { \\u0031: 3 };', line: 1, column: 11, length: 6 },
    { code: 'let \\u0069f = 3;', line: 1, column: 5, length: 7 },
    { code: 'console.log(1);\no.\\u{110000};', line: 2, column: 3, length: 10 },
    { code: 'console.log(1);\n  let y = ;\n  let z = ;', line: 2, column: 9, length: 1 },
    { code: 'function f() {\n  let x = (1 + 2;\n}', line: 2, column: 17, length: 0 },
  ])('stops before execution at the first syntax error in $code', ({ code, line, column, length }, { onTestFinished }) => {
    const { adapter, dispose } = program(code)
    onTestFinished(dispose)
    const at = { line, column, length }
    expect(adapter.state.error).toMatchObject({ kind: 'parse', at })
    expect(adapter.state.currentLocation).toEqual(at)
    expect(adapter.source!.errorRange(at)).toEqual({ startLine: line, startColumn: column, endLine: line, endColumn: column + length })
    expect(adapter.state.halted).toBe(true)
    expect(adapter.step().done).toBe(true)
    expect(adapter.history!.position).toBe(0)
    expect(adapter.state.stdout).toBe('')
    expect(adapter.recentEvents.value).toMatchObject([{ kind: 'error', errorKind: 'parse', at }])
  })

  it.for([
    { code: 'let [a, b] = [1, 2];', kind: 'unsupported', column: 5, length: 6 },
    { code: 'let x = 1; const x = 2;', kind: 'runtime', column: 18, length: 1 },
    { code: 'const x;', kind: 'runtime', column: 7, length: 1 },
  ])('keeps the error kind and location for $code during hoisting', ({ code, kind, column, length }, { onTestFinished }) => {
    const { adapter, dispose } = program(code)
    onTestFinished(dispose)
    expect(adapter.state.error).toMatchObject({ kind, at: { line: 1, column, length } })
    expect(adapter.state.halted).toBe(true)
  })
})

describe('javaScript source lens', () => {
  it('traces the stored elements visited during nested conversion and highlights the operand once', ({ onTestFinished }) => {
    const p = program('const a = [[3], , null, undefined];\nconst n = +a;')
    onTestFinished(p.dispose)
    p.step()
    const reads = [['f0:a'], ['#1', 'length'], ['#1', 0], ['#2', 'length'], ['#2', 0], ['#1', 2], ['#1', 3]]
    expect(p.step().reads).toEqual(reads)
    expect(names(p.adapter.lastStep.value.reads)).toEqual(reads)
    expect(p.adapter.source!.current().accesses?.reads).toEqual([{ startLine: 2, startColumn: 12, endLine: 2, endColumn: 13 }])
    const edge = p.adapter.recentEvents.value.find(event => event.kind === 'ref' && event.from.kind === 'field' && event.from.loc.key === '#1')
    expect(edge).toMatchObject({ from: { path: [0] }, to: { key: '#2' } })
  })

  it('stops recording at a shadowed method or a failed nested conversion', ({ onTestFinished }) => {
    const p = program('const a = [7]; a.join = false; a + 1; const b = [{ toString: 0 }, 2]; +b;')
    onTestFinished(p.dispose)
    p.step()
    p.step()
    expect(p.step().reads).toEqual([['f0:a'], ['#1', 'join']])
    p.step()
    p.step()
    expect(p.adapter.state.error?.message).toBe('Cannot convert object to primitive value')
    expect(names(p.adapter.lastStep.value.reads)).toEqual([['f0:b'], ['#2', 'length'], ['#2', 0], ['#3', 'toString']])
  })

  it.for([
    { expression: '({})[a]', first: 'toString', second: 'valueOf' },
    { expression: '2 + a', first: 'valueOf', second: 'toString' },
  ])('reads shadowed conversion methods in order for $expression', ({ expression, first, second }, { onTestFinished }) => {
    const p = program(`const a = { valueOf: 0, toString: null }; ${expression};`)
    onTestFinished(p.dispose)
    p.step()
    p.step()
    expect(names(p.adapter.lastStep.value.reads)).toEqual([['f0:a'], ['#1', first], ['#1', second]])
  })

  it('converts a key and a length but skips conversion for identity, truthiness and skipped operands', ({ onTestFinished }) => {
    const p = program('const a = []; const field = ["length"]; const size = [2]; a[field] = size; a === a; !a; false && +a;')
    onTestFinished(p.dispose)
    p.step()
    p.step()
    p.step()
    expect(p.step()).toEqual({
      reads: [['f0:a'], ['f0:field'], ['f0:size'], ['#2', 'length'], ['#2', 0], ['#3', 'length'], ['#3', 0]],
      writes: [['#1', 'length']],
    })
    expect(p.step().reads).toEqual([['f0:a'], ['f0:a']])
    expect(p.step().reads).toEqual([['f0:a']])
    expect(p.step().reads).toEqual([])
  })

  it('records conversion after a suspended right operand and repeats the reads on replay', async ({ onTestFinished }) => {
    const p = program('let x = [2]; function change() { x[0] = 4; return 3; } x += change();')
    onTestFinished(p.dispose)
    p.step()
    expect(p.step().writes).toEqual([['#1', 0]])
    expect(p.step().reads).toEqual([])
    const position = p.adapter.history!.position
    const effects = { reads: [['f0:x'], ['#1', 'length'], ['#1', 0]], writes: [['f0:x']] }
    expect(p.step()).toEqual(effects)
    const conversion = p.adapter.lastStep.value
    expect(names(conversion.reads)).toEqual([['#1', 'length'], ['#1', 0]])
    await p.adapter.history!.seek(position)
    expect(p.step()).toEqual(effects)
    expect(p.adapter.lastStep.value).toEqual(conversion)
  })

  it('keeps the original range of an escaped name while tracing its decoded target', ({ onTestFinished }) => {
    const p = program('let \\u0061 = 1;\nconst o = { a };\no.\\u{61} = a;')
    onTestFinished(p.dispose)
    expect(p.step().writes).toEqual([['f0:a']])
    p.step()
    expect(p.step().writes).toEqual([['#1', 'a']])
    expect(p.adapter.source!.current().accesses?.writes).toEqual([{ startLine: 3, startColumn: 3, endLine: 3, endColumn: 9 }])
    expect(p.adapter.source!.occurrences({ key: 'f0:a', address: null })).toEqual([
      { startLine: 1, startColumn: 5, endLine: 1, endColumn: 11 },
      { startLine: 2, startColumn: 13, endLine: 2, endColumn: 14 },
      { startLine: 3, startColumn: 12, endLine: 3, endColumn: 13 },
    ])
  })

  it('marks the failing identifier independently of earlier statements on its line', ({ onTestFinished }) => {
    const code = 'let n = 0; console.log(n++, unknown);'
    const p = program(code)
    onTestFinished(p.dispose)
    p.step()
    p.step()
    const at = p.adapter.state.error?.at
    const column = code.indexOf('unknown') + 1
    expect(at).toEqual({ line: 1, column, length: 7 })
    expect(p.adapter.source!.errorRange(at!)).toEqual({ startLine: 1, startColumn: column, endLine: 1, endColumn: column + 7 })
  })

  it('exposes a return value only during the return pause, with its source and the caller’s object identity', ({ onTestFinished }) => {
    const p = program('function make(n) { return { n }; }\nconst item = make(2);')
    onTestFinished(p.dispose)
    p.step()
    const values = p.adapter.values!
    const result = values.scopes!()[0].returnValue!
    expect(result?.display).toBe('#1')
    expect(result.varName).toBeNull()
    expect(values.at(result.loc)).toBe(result)
    expect(p.adapter.source!.occurrences(result.loc)).toEqual([{ startLine: 1, startColumn: 27, endLine: 1, endColumn: 32 }])
    expect(values.scopeStack!().frames.at(-1)?.scopes[0].returnValue).toBe(result)
    p.step()
    expect(values.at(result.loc)).toBeNull()
    expect(values.at({ key: 'f0:item', address: null })?.pointer?.target.key).toBe(result.pointer?.target.key)
  })

  it('marks only the return keyword when the next line starts a separate expression', ({ onTestFinished }) => {
    const p = program('function f() {\n  return\n  (1);\n}\nf();')
    onTestFinished(p.dispose)
    expect(p.step()).toEqual({ reads: [], writes: [] })
    const result = p.adapter.values!.scopes!()[0].returnValue!
    expect(result.display).toBe('undefined')
    const range = { startLine: 2, startColumn: 3, endLine: 2, endColumn: 9 }
    expect(p.adapter.source!.current().range).toEqual(range)
    expect(p.adapter.source!.occurrences(result.loc)).toEqual([range])
  })

  it('links the expression after a loop’s bare return to the outer binding across replay', async ({ onTestFinished }) => {
    const p = program('let i = 5;\nfunction f() {\n  for (let i = 0; i < 0; i++) return\n  (i++);\n}\nf(); console.log(i);')
    onTestFinished(p.dispose)
    const { values, source, history, state } = p.adapter
    p.step()
    p.step()
    const loopStep = history!.position
    const checkUpdate = () => {
      const global = values!.roots().find(root => root.loc.key === 'f0:i')!
      const loop = values!.roots().find(root => root.varName === 'i' && root !== global)!
      expect(source!.occurrences(global.loc).map(range => range.startLine)).toEqual([1, 4, 6])
      expect(source!.occurrences(loop.loc).map(range => range.startLine)).toEqual([3, 3, 3])
      p.step()
      expect(p.step()).toEqual({ reads: [['f0:i']], writes: [['f0:i']] })
      expect(source!.current().range?.startLine).toBe(4)
      expect(values!.at(global.loc)?.display).toBe('6')
    }
    checkUpdate()
    await history!.seek(loopStep)
    checkUpdate()
    p.step()
    p.step()
    expect(state.stdout).toBe('6\n')
  })

  it.for([
    { body: 'return (i);', local: [3, 3, 3, 3], outer: [1] },
    { body: '{ return\n (i); }', local: [3, 3, 3, 4], outer: [1] },
    { body: 'if (true) return 1; else return\n (i);', local: [3, 3, 3], outer: [1, 4] },
    { body: 'if (true) return /*\n*/ (i);', local: [3, 3, 3], outer: [1, 4] },
  ])('preserves lexical ownership for a loop ending in $body', ({ body, local, outer }, { onTestFinished }) => {
    const p = program(`let i = 5;\nfunction f() {\n  for (let i = 0; i < 1; i++) ${body}\n}\nf();`)
    onTestFinished(p.dispose)
    p.step()
    p.step()
    const { values, source } = p.adapter
    const lines = (value: string) => {
      const binding = values!.roots().find(root => root.varName === 'i' && root.display === value)!
      return source!.occurrences(binding.loc).map(range => range.startLine)
    }
    expect(lines('0')).toEqual(local)
    expect(lines('5')).toEqual(outer)
  })

  it('keeps yielding on an empty, infinite loop', ({ onTestFinished }) => {
    const p = program('for (;;) {}')
    onTestFinished(p.dispose)
    for (let i = 0; i < 5; i++) {
      p.step()
      expect(p.adapter.state.error).toBeNull()
      expect(p.adapter.source!.current().range).toEqual({ startLine: 1, startColumn: 1, endLine: 1, endColumn: 4 })
    }
  })

  it('traces the actual element and index before an update, without re-evaluating them', ({ onTestFinished }) => {
    const p = program('let i = 0; const a = [2, 7]; a[i++] += a[1];')
    onTestFinished(p.dispose)
    expect(p.effects()).toEqual({ reads: [], writes: [] })
    expect(p.step()).toEqual({ reads: [], writes: [['f0:i']] })
    p.step()
    const actual = p.step()
    expect(actual.reads).toEqual([['f0:a'], ['f0:i'], ['#1', 0], ['f0:a'], ['#1', 1]])
    expect(actual.writes).toEqual([['f0:i'], ['#1', 0]])
    expect(p.effects()).toEqual(actual)
    expect(p.adapter.values!.at({ key: 'f0:i', address: null })!.display).toBe('1')
    expect(p.adapter.values!.at({ key: '#1[0]', address: null })!.display).toBe('9')
    expect(p.adapter.lastStep.value.reads).toHaveLength(5)
    expect(p.step()).toEqual({ reads: [], writes: [] })
  })

  it('marks executed operands only, with exact source ranges for multiline and same-line statements', ({ onTestFinished }) => {
    const code = 'let a = 1; let b = 0; b =\n  a || b;'
    const p = program(code)
    onTestFinished(p.dispose)
    p.step()
    p.step()
    expect(p.step()).toEqual({ reads: [['f0:a']], writes: [['f0:b']] })
    expect(p.adapter.source!.current()).toMatchObject({
      range: { startLine: 1, startColumn: 23, endLine: 2, endColumn: 10 },
      accesses: {
        reads: [{ startLine: 2, startColumn: 3, endLine: 2, endColumn: 4 }],
        writes: [{ startLine: 1, startColumn: 23, endLine: 1, endColumn: 24 }],
      },
    })
    p.adapter.reset()
    expect(p.effects()).toEqual({ reads: [], writes: [] })
    expect(p.adapter.source!.current().range).toBeNull()
  })

  it('keeps suspended expressions separate and restores their inputs on return', ({ onTestFinished }) => {
    const p = program('const a = 3; function f(a) { return a + 1; } const result = a + f(a);')
    onTestFinished(p.dispose)
    p.step()
    expect(p.step()).toEqual({ reads: [['f1:a']], writes: [] })
    expect(p.step()).toEqual({ reads: [['f0:a'], ['f0:a']], writes: [['f0:result']] })
    expect(p.adapter.lastStep.value.reads).toEqual([])
  })

  it('resolves shadowed bindings, aliased fields and simultaneous reads and writes', ({ onTestFinished }) => {
    const p = program('const x = { n: 1 }; { const x = { n: 5 }; const y = x; y.n = x.n + 1; } x.n++;')
    onTestFinished(p.dispose)
    p.step()
    p.step()
    p.step()
    expect(p.step()).toEqual({ reads: [['f0:s1:y'], ['f0:s1:x'], ['#2', 'n']], writes: [['#2', 'n']] })
    expect(p.step()).toEqual({ reads: [['f0:x'], ['#1', 'n']], writes: [['#1', 'n']] })
  })

  it('records push destinations as writes, even for references, and pop as a read and write', ({ onTestFinished }) => {
    const p = program('const a = []; const x = {}; a.push(x); let out = a.pop();')
    onTestFinished(p.dispose)
    p.step()
    p.step()
    expect(p.step()).toEqual({ reads: [['f0:a'], ['f0:x']], writes: [['#1', 0]] })
    expect(p.adapter.lastStep.value.reads).toHaveLength(2)
    expect(p.step()).toEqual({ reads: [['f0:a'], ['#1', 0]], writes: [['#1', 0], ['f0:out']] })
  })

  it('clears the previous statement on error and keeps observed partial effects', ({ onTestFinished }) => {
    const p = program('let i = 0; console.log(i++, unknown);')
    onTestFinished(p.dispose)
    p.step()
    expect(p.step()).toEqual({ reads: [], writes: [] })
    expect(p.adapter.state.error?.kind).toBe('runtime')
    expect(p.adapter.lastStep.value.reads).toHaveLength(1)
    expect(p.adapter.lastStep.value.writes).toHaveLength(1)
  })

  it('links reads of a shadowed undefined only to its local declaration', ({ onTestFinished }) => {
    const p = program('console.log(undefined);\n{ let undefined = 5;\nconsole.log(undefined); }\nconsole.log(undefined);')
    onTestFinished(p.dispose)
    expect(p.step().reads).toEqual([])
    const { writes } = p.step()
    expect(p.step().reads).toEqual(writes)
    const local = p.adapter.values!.roots().find(root => root.varName === 'undefined')!
    expect(p.adapter.source!.occurrences(local.loc).map(range => range.startLine)).toEqual([2, 3])
    expect(p.step().reads).toEqual([])
  })

  it('finds addressless variable occurrences while excluding strings and property names', () => {
    const code = shallowRef('let x = 1;\nlet object = { x: "x" };\nx = x + 1;')
    const tree = shallowRef(parser.parse(code.value)!)
    const scope = effectScope()
    const adapter = scope.run(() => useJsAdapter(code, tree))!
    const source = adapter.source!
    adapter.init()
    for (let i = 0; i < 5 && !adapter.values!.roots().some(root => root.varName === 'x'); i++)
      adapter.step()
    const variable = adapter.values!.roots().find(root => root.varName === 'x')!
    expect(variable.loc.address).toBeNull()
    expect(source.occurrences(variable.loc)).toEqual([
      { startLine: 1, startColumn: 5, endLine: 1, endColumn: 6 },
      { startLine: 3, startColumn: 1, endLine: 3, endColumn: 2 },
      { startLine: 3, startColumn: 5, endLine: 3, endColumn: 6 },
    ])
    expect(source.current().availability).toBe('user')
    expect(source.errorRange({ line: 3 })).toEqual({ startLine: 3, startColumn: 1, endLine: 3, endColumn: 11 })
    adapter.dispose()
    scope.stop()
    tree.value.delete()
  })
})
