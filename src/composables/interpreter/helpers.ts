import type { ValueNode, ValuesLens } from '../adapters/values'
import type { PointerArrow } from '../useHoverHighlight'
import type { CppType, CppValue } from './types'
import { arrowOf } from '../adapters/values'
import { NULL_ADDRESS } from './types'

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
    return `${formatType(type.to)}*`
  if (type.type === 'array')
    return `${formatType(type.of)}[${type.size}]`
  if (type.type === 'struct')
    return type.name
  return '?'
}

export function formatAddr(addr: number): string {
  return `0x${addr.toString(16).padStart(3, '0')}`
}

/**
 * "arr" at offset 0, "arr+4" otherwise — shared by DetailPanel's raw-byte
 *  dl and FieldTable's typed byte-detail banner (both render a symbols-lens
 *  hit the same way).
 */
export function formatSymbol(symbol: { name: string, offset: number }): string {
  return symbol.offset === 0 ? symbol.name : `${symbol.name}+${symbol.offset}`
}

/**
 * Resolve the byte at `address` to the pointer arrow it represents, or null
 *  when the byte isn't part of a live pointer scalar (padding, dead/absent
 *  allocation, non-pointer leaf, or an addressless object producer). A thin
 *  wrapper over the values lens: `at()` finds the owning leaf and `arrowOf`
 *  yields the numeric glue arrow (total function — never throws). `null` lens
 *  (MIPS) yields no arrow. Shared by ByteMap (hover sync), MemoryMap (pinned
 *  arrows), and DataStructureView (DS-view arrow / pointer-card hover).
 */
export function resolvePointerArrow(lens: ValuesLens | null, address: number): PointerArrow | null {
  const node: ValueNode | null = lens?.at(address) ?? null
  if (!node)
    return null
  return arrowOf(node)
}

export function castIfNull(type: CppType, value: CppValue | null): CppValue {
  // Array-to-pointer decay: int *p = arr  →  p stores arr.base
  if (
    value != null
    && typeof value === 'object'
    && value.type === 'array'
    && typeof type === 'object'
    && type.type === 'pointer'
  ) {
    return { type: 'pointer', address: value.base }
  }
  if (value != null)
    return value

  switch (type) {
    case 'int':
    case 'float':
    case 'double':
    case 'char':
      return 0
    case 'bool':
      return false
    case 'void':
      throw new Error('Cannot assign null to void type')
    default:
      switch (type.type) {
        case 'pointer':
          return { type: 'pointer', address: NULL_ADDRESS }
        default:
          throw new Error(`Cannot assign null to type: ${JSON.stringify(type)}`)
      }
  }
}
