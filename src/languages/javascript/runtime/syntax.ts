import type { Node as SyntaxNode } from 'web-tree-sitter'
import { JsInterpreterError } from './types'

export function decodeEscape(raw: string, node: SyntaxNode): string {
  const hex = raw.startsWith('\\u{') ? raw.slice(3, -1) : raw.slice(2)
  const codePoint = Number.parseInt(hex, 16)
  if (!Number.isInteger(codePoint) || codePoint > 0x10FFFF)
    throw new JsInterpreterError('Invalid Unicode escape', node, 'parse')
  return String.fromCodePoint(codePoint)
}

const reserved = new Set([
  'break',
  'case',
  'catch',
  'class',
  'const',
  'continue',
  'debugger',
  'default',
  'delete',
  'do',
  'else',
  'enum',
  'export',
  'extends',
  'false',
  'finally',
  'for',
  'function',
  'if',
  'import',
  'in',
  'instanceof',
  'new',
  'null',
  'return',
  'super',
  'switch',
  'this',
  'throw',
  'true',
  'try',
  'typeof',
  'var',
  'void',
  'while',
  'with',
])

/** Keep the original node for source ranges, but compare names by their Unicode spelling. */
export function identifierName(node: SyntaxNode): string {
  const raw = node.text
  if (!raw.includes('\\'))
    return raw
  const name = raw.replace(/\\u(?:\{[\da-fA-F]+\}|[\da-fA-F]{4})/g, (escape, offset: number) => {
    const char = decodeEscape(escape, node)
    const valid = offset === 0 ? /[$_\p{ID_Start}]/u : /[$\u200C\u200D\p{ID_Continue}]/u
    if (!valid.test(char))
      throw new JsInterpreterError('Invalid identifier escape', node, 'parse')
    return char
  })
  if (node.type !== 'property_identifier' && reserved.has(name))
    throw new JsInterpreterError('Reserved word in identifier', node, 'parse')
  return name
}

// Tree-sitter can attach a following '(', '[', '+' or '-' expression across
// a line terminator. JavaScript ends the return at the keyword in that case.
export function returnParts(node: SyntaxNode) {
  const expr = node.namedChildren.find(child => child.type !== 'comment')
  if (expr && /[\n\r\u2028\u2029]/.test(node.text.slice(0, expr.startIndex - node.startIndex)))
    return { statement: node.firstChild!, following: expr }
  return { statement: node, expr }
}

// An unbraced body can end in a bare return. If control falls through the
// enclosing statement, the expression on the next line still runs once.
export function followingReturnExpression(statement: SyntaxNode) {
  let tail = statement
  while (['if_statement', 'else_clause', 'while_statement', 'for_statement'].includes(tail.type))
    tail = tail.lastNamedChild!
  return tail.type === 'return_statement' ? returnParts(tail).following : undefined
}
