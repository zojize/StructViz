import type { Node as SyntaxNode } from 'web-tree-sitter'
import type { CppType, CppValue } from './types'
import { NULL_ADDRESS, UnsupportedError } from './types'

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
    return { type: 'pointer', address: value.base, pointee: value.elementType }
  return value
}

export function convertValue(type: CppType, value: CppValue | null): CppValue {
  if (type === 'bool')
    return isTruthy(value)
  if (typeof type === 'object' && type.type === 'pointer') {
    if (value === null || value === 0)
      return { type: 'pointer', address: NULL_ADDRESS, pointee: type.to }
    value = decayArray(value)
    if (typeof value === 'object' && value?.type === 'pointer' && value.pointeeConst && !type.pointeeConst)
      throw new UnsupportedError('discarding const from a character pointer')
  }
  // Function results can go straight into another expression without a
  // memory write. Apply the same widths as the scalar memory layout here.
  switch (type) {
    case 'int':
      return Number(value) | 0
    case 'float':
      return Math.fround(Number(value))
    case 'double':
      return Number(value)
    case 'char':
      return Number(value) << 24 >> 24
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
