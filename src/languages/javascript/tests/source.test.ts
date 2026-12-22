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

describe('javaScript source lens', () => {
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
