import type { Node as SyntaxNode } from 'web-tree-sitter'
import type { InterpreterContext } from './types'
import { UnsupportedError } from './types'

const encoder = new TextEncoder()
const escapes: Record<string, string> = {
  'a': '\x07',
  'b': '\b',
  'f': '\f',
  'n': '\n',
  'r': '\r',
  't': '\t',
  'v': '\v',
  '\\': '\\',
  '"': '"',
  '\'': '\'',
  '?': '?',
}

// A leading zero selects octal only on integers. 010.5 and 010e1 stay decimal.
export function numericLiteral(text: string): number {
  return /^[-+]?0[0-7]+$/.test(text) ? Number.parseInt(text, 8) : Number(text)
}

export function literalBytes(node: SyntaxNode): Uint8Array {
  const bytes: number[] = []
  const parts = node.type === 'concatenated_string' ? node.namedChildren : [node]
  for (const part of parts) {
    if (part.type === 'comment')
      continue
    if (part.type !== 'string_literal' && part.type !== 'char_literal')
      throw new UnsupportedError(part.type, part)
    for (const child of part.namedChildren) {
      let text = child.text
      if (child.type === 'escape_sequence') {
        const code = text.slice(1)
        if (/^x[\da-f]+$/i.test(code)) {
          bytes.push(Number.parseInt(code.slice(1), 16))
          continue
        }
        if (/^[0-7]{1,3}$/.test(code)) {
          bytes.push(Number.parseInt(code, 8))
          continue
        }
        if (/^u[\da-f]{4,8}$/i.test(code))
          text = String.fromCodePoint(Number.parseInt(code.slice(1), 16))
        else if (code in escapes)
          text = escapes[code]
        else
          throw new UnsupportedError(`escape sequence ${text}`, child)
      }
      for (const byte of encoder.encode(text))
        bytes.push(byte)
    }
  }
  return Uint8Array.from(bytes)
}

export function charLiteral(node: SyntaxNode): number {
  const bytes = literalBytes(node)
  if (bytes.length !== 1)
    throw new UnsupportedError('multi-byte character literal', node)
  return new DataView(bytes.buffer).getInt8(0)
}

export function stringLiteralAddress(node: SyntaxNode, context: InterpreterContext): number {
  const cached = context.stringLiterals.get(node.startIndex)
  if (cached !== undefined)
    return cached

  const bytes = literalBytes(node)
  // Global storage outlives the current frame. The final zero byte terminates the string.
  const base = context.memory.allocArray('char', bytes.length + 1, 'global')
  context.memory.space.buffer.set(bytes, base)
  context.memory.space.allocations.get(base)!.readOnly = true
  context.stringLiterals.set(node.startIndex, base)
  return base
}
