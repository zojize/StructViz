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

/** Integer spellings shared by fixed array bounds and expressions. */
export function integerLiteral(text: string): number {
  const match = /^([+-]?)(0x[\da-f]+|0b[01]+|0[0-7]*|[1-9]\d*)(?:u(?:ll?)?|ll?u?)?$/i.exec(text)
  if (!match)
    return Number.NaN
  const [, sign, digits] = match
  const value = /^0[0-7]/.test(digits) ? Number.parseInt(digits, 8) : Number(digits)
  return sign === '-' ? -value : value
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
        // The grammar includes up to three decimal digits in one escape.
        // Only its octal prefix belongs to the escape (e.g. "\\09").
        const octal = /^[0-7]{1,3}/.exec(code)?.[0]
        if (octal) {
          bytes.push(Number.parseInt(octal, 8))
          text = code.slice(octal.length)
        }
        else if (/^u[\da-f]{4,8}$/i.test(code)) {
          text = String.fromCodePoint(Number.parseInt(code.slice(1), 16))
        }
        else if (code in escapes) {
          text = escapes[code]
        }
        else {
          throw new UnsupportedError(`escape sequence ${text}`, child)
        }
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
    return cached.base

  const bytes = literalBytes(node)
  // Global storage outlives the current frame. The final zero byte terminates the string.
  const base = context.memory.allocString(bytes, bytes.length + 1, 'global', true)
  context.stringLiterals.set(node.startIndex, { base, node })
  return base
}
