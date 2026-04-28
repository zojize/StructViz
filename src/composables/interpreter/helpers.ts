import type { AdapterQuery } from '../adapters/types'
import type { PointerArrow } from '../useHoverHighlight'
import type { CppType, CppValue } from './types'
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

export function formatValue(value: CppValue): string {
  if (typeof value === 'number' || typeof value === 'boolean')
    return String(value)
  if (typeof value === 'object') {
    if (value.type === 'pointer')
      return value.address === NULL_ADDRESS ? 'NULL' : formatAddr(value.address)
    if (value.type === 'struct')
      return `${value.name} {...}`
    if (value.type === 'array')
      return `[${value.length}]`
  }
  return String(value)
}

export function isPointerValue(value: CppValue): value is { type: 'pointer', address: number } {
  return typeof value === 'object' && value.type === 'pointer'
}

/**
 * Resolve the byte at `address` to the pointer arrow it represents, or null
 *  when the byte isn't part of a live pointer scalar. Returns null for
 *  padding, dead allocations, non-pointer leaf types, or if reading the
 *  scalar throws (e.g. UseAfterFreeError on a freed alloc — caller stays
 *  responsible for surfacing that, we just suppress the arrow). Shared by
 *  ByteMap (hover sync), MemoryMap (pinned arrows), and DataStructureView
 *  (DS-view arrow / pointer-card hover) — three sites that previously
 *  reimplemented this same shape.
 */
export function resolvePointerArrow(query: AdapterQuery, address: number): PointerArrow | null {
  const info = query.describeByte(address)
  if (!info || info.isPadding || info.allocation.dead)
    return null
  const leafType = info.leafType
  if (typeof leafType !== 'object' || leafType.type !== 'pointer')
    return null
  try {
    const target = query.readScalar(info.leafBase, leafType) as number
    return { source: info.leafBase, sourceSize: info.leafSize, target }
  }
  catch {
    return null
  }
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
