import type { Node as SyntaxNode } from 'web-tree-sitter'
import type { CppType, CppValue, PointerValue } from './types'
import { InterpreterError, NULL_ADDRESS, UnsupportedError } from './types'

export function asserts(condition: any, message?: string): asserts condition {
  if (!condition) {
    throw new Error(message ?? 'Assertion failed')
  }
}

export function checksDefined<T>(value: T | undefined): T {
  asserts(value !== undefined)
  return value
}

export function getGeneratorReturn<T>(gen: Generator<any, T>): T {
  let ret = gen.next()
  while (!ret.done)
    ret = gen.next()
  return ret.value
}

export function unwrapParentheses(node: SyntaxNode): SyntaxNode {
  while (node.type === 'parenthesized_expression')
    node = node.namedChildren.find(child => child.type !== 'comment')!
  return node
}

export function isTruthy(value: CppValue | null): boolean {
  if (value === null || value === undefined)
    return false
  switch (typeof value) {
    case 'number':
      return value !== 0
    case 'boolean':
      return value
    case 'object':
      switch (value.type) {
        case 'pointer':
          return value.address !== NULL_ADDRESS
        case 'array':
          return true
        case 'struct':
          return true
      }
  }
}

export function formatType(type: CppType): string {
  if (typeof type === 'string')
    return type
  if (type.type === 'pointer')
    return `${type.pointeeConst ? 'const ' : ''}${formatType(type.to)}*`
  if (type.type === 'array')
    return `${formatType(type.of)}[${type.size}]`
  if (type.type === 'struct')
    return type.name
  return '?'
}

export function decayArray(value: CppValue | null): CppValue | null {
  if (typeof value === 'object' && value?.type === 'array')
    return { type: 'pointer', address: value.base, pointee: value.elementType, array: { index: 0, length: value.length } }
  return value
}

export function outsideArray({ array }: PointerValue) {
  return array !== undefined && (array.index < 0 || array.index >= array.length)
}

// Both bitwise narrowing and DataView stores silently turn NaN and infinity into zero.
export function checkIntegerStore(type: CppType, value: CppValue | null, node?: SyntaxNode) {
  if ((type === 'int' || type === 'char') && !Number.isFinite(Number(value)))
    throw new InterpreterError('Cannot store a non-finite result in an integer', node)
}

export function convertValue(type: CppType, value: CppValue | null, node?: SyntaxNode): CppValue {
  if (type === 'bool')
    return isTruthy(value)
  if (typeof type === 'object' && type.type === 'pointer') {
    if (value === null || value === 0)
      return { type: 'pointer', address: NULL_ADDRESS, pointee: type.to }
    value = decayArray(value)
    if (typeof value === 'object' && value?.type === 'pointer' && value.pointeeConst && !type.pointeeConst)
      throw new UnsupportedError('discarding const from a character pointer', node)
  }
  // Function results can go straight into another expression without a
  // memory write. Apply the same widths as the scalar memory layout here.
  switch (type) {
    case 'int':
    case 'char':
      checkIntegerStore(type, value, node)
      return type === 'int' ? Number(value) | 0 : Number(value) << 24 >> 24
    case 'float':
      return Math.fround(Number(value))
    case 'double':
      return Number(value)
    case 'void':
      if (value === null)
        throw new Error('Cannot assign null to void type')
      return value
    default:
      if (value === null)
        throw new Error(`Cannot assign null to type: ${JSON.stringify(type)}`)
      return value
  }
}
