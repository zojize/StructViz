import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { shallowRef } from 'vue'
import { Language, Parser } from 'web-tree-sitter'
import { useCppAdapter } from '../adapter'
import { useCppInterpreter } from '../runtime'
import { createCppSource } from '../source'

let parser: Parser
beforeAll(async () => {
  await Parser.init()
  parser = new Parser()
  parser.setLanguage(await Language.load('src/languages/cpp/assets/grammar.wasm'))
})
afterAll(() => parser.delete())

describe('c++ source lens', () => {
  it('returns plain ranges and paused targets independently of completed effects', () => {
    const tree = parser.parse('int main() { int x = 1; x = x + 2; return x; }')!
    const cpp = useCppInterpreter(shallowRef(tree))
    const adapter = useCppAdapter(cpp)
    const source = createCppSource(adapter, cpp)
    adapter.init()
    for (let i = 0; i < 5 && !adapter.values!.roots().some(root => root.varName === 'x'); i++)
      adapter.step()
    const variable = adapter.values!.roots().find(root => root.varName === 'x')!
    expect(variable).toBeDefined()
    const ranges = source.occurrences(variable.loc)
    expect(ranges).toHaveLength(4)
    expect(ranges.every(range => Object.keys(range).sort().join(',') === 'endColumn,endLine,startColumn,startLine')).toBe(true)
    expect(source.current().availability).toBe('user')
    expect(source.statement().writes).toEqual([{ kind: 'byte', address: variable.loc.address, length: 1 }])
    expect(source.statement().reads).toEqual([])
    adapter.step()
    expect(source.statement().reads).toEqual([{ kind: 'byte', address: variable.loc.address, length: 1 }])
    adapter.reset()
    expect(source.current()).toEqual({ availability: 'none', range: null })
    expect(source.statement()).toEqual({ reads: [], writes: [] })
    adapter.dispose()
    tree.delete()
  })
})
