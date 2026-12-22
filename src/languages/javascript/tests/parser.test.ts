// test/tree-sitter-javascript.test.ts
// Smoke test for the tree-sitter-javascript grammar built by
// `bun run build:tree-sitter-javascript` (mirrors the cpp grammar's build +
// load story — see test/adapters/cpp.test.ts and friends). Confirms the
// checked-in src/languages/javascript/assets/grammar.wasm actually loads under
// web-tree-sitter and parses valid JS before any interpreter/adapter code
// depends on it (Task 4+).
import { beforeAll, describe, expect, it } from 'vitest'
import { Language, Parser } from 'web-tree-sitter'

let parser: Parser

beforeAll(async () => {
  await Parser.init()
  const lang = await Language.load('src/languages/javascript/assets/grammar.wasm')
  parser = new Parser()
  parser.setLanguage(lang)
})

describe('tree-sitter-javascript grammar', () => {
  it('parses a `let` declaration with no errors', () => {
    const tree = parser.parse('let x = 1')
    expect(tree).not.toBeNull()

    const root = tree!.rootNode
    expect(root.type).toBe('program')
    expect(root.hasError).toBe(false)

    const decl = root.firstChild!
    expect(decl.type).toBe('lexical_declaration')

    const declarator = decl.namedChild(0)!
    expect(declarator.type).toBe('variable_declarator')
    expect(declarator.childForFieldName('name')!.text).toBe('x')
    expect(declarator.childForFieldName('value')!.text).toBe('1')
  })
})
