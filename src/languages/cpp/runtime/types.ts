import type { Node as SyntaxNode } from 'web-tree-sitter'
import type { LayoutNode } from './layout'
// NOTE: import type (erased at runtime) avoids a circular value-level import;
// MemoryManager is only referenced in the InterpreterContext type.
import type { MemoryManager } from './memory'
import type { ArrowFieldMeta, StructAnnotations } from '~/composables/vizAnnotations'
import type { GridLayoutHint } from '~/language-support/contract/values'

// eslint-disable-next-line unused-imports/no-unused-vars
const CppPrimitiveTypes = ['int', 'float', 'double', 'char', 'bool', 'void'] as const
export type CppPrimitiveType = (typeof CppPrimitiveTypes)[number]

export interface PointerType { type: 'pointer', to: CppType, pointeeConst?: boolean }

export type CppType
  = | CppPrimitiveType
    | PointerType
    | { type: 'array', of: CppType, size: number }
    | { type: 'struct', name: string }

export const NULL_ADDRESS = 0

export interface PointerValue {
  type: 'pointer'
  address: number
  pointee: CppType
  pointeeConst?: boolean
  /** An end pointer and the next allocation can have the same byte address. */
  array?: { index: number, length: number }
}

/**
 * Transient carry type for expression evaluation.
 *  Storage representation is always bytes in AddressSpace.buffer.
 */
export type CppValue
  = | number
    | boolean
    | PointerValue
    | { type: 'array', base: number, length: number, elementType: CppType }
    | { type: 'struct', name: string, base: number }

export type MemoryRegion = 'global' | 'stack' | 'heap'

export interface Allocation {
  base: number
  size: number
  region: MemoryRegion
  dead: boolean
  readOnly?: boolean
  layout: LayoutNode
}

/** Stack grows up from 1, heap grows down from MEMORY_SIZE. */
export const MEMORY_SIZE = 16384

export interface AddressSpace {
  buffer: Uint8Array
  view: DataView
  allocations: Map<number, Allocation>
  /** Next stack/global address (grows upward from 1) */
  stackTop: number
  /** Next heap address (grows downward from MEMORY_SIZE) */
  heapBottom: number
  /** Bumped after each write to invalidate reactive reads */
  version: number
  /**
   * 1 byte per address: 1 = byte has been written by the program.
   * Distinct from allocation membership — a MIPS sw marks bytes written
   * without creating an allocation. Drives "alive but untyped" byte styling
   * in the byte view. Cleared by reset().
   */
  bytesWritten: Uint8Array
}

export interface EnvEntry {
  type: CppType
  address: number
  /** Source offset of this declaration, shared by recursive invocations. */
  declaration: number
}

export interface NamedDeclaration {
  type: CppType
  name: string
  identifier: SyntaxNode
}

export interface FunctionDef {
  returnType: CppType
  params: NamedDeclaration[]
  body: SyntaxNode
}

/** Alias of the language-neutral `ArrowFieldMeta` — kept for existing importers. */
export type FieldMeta = ArrowFieldMeta

/** Alias of the language-neutral `StructAnnotations` — kept for existing importers. */
export type StructMeta = StructAnnotations

export interface CppAccess {
  kind: 'read' | 'write'
  /** String scans have byte effects without a second source operand. */
  node?: SyntaxNode
  address: number
  length: number
}

export interface InterpreterContext {
  structs: Record<string, Record<string, CppType>>
  /** Per-struct cached layout (added in this refactor) */
  structLayouts: Record<string, LayoutNode>
  /** Per-field metadata parsed from JSDoc annotations */
  structFieldMeta: Record<string, Record<string, FieldMeta>>
  /** Per-struct metadata parsed from JSDoc annotations */
  structMeta: Record<string, StructMeta>
  /**
   * Per-variable `@viz-layout` hint, keyed by declared variable name. Populated
   * when a declaration is processed (file-scope in init, function-body in
   * evaluate) from a `@viz-layout grid …` comment immediately above it; the
   * values lens attaches it to a matching array ROOT. Cleared by reset().
   */
  varLayoutMeta: Record<string, GridLayoutHint>
  functions: Record<string, FunctionDef>
  globalEnv: Record<string, EnvEntry>
  envStack: Record<string, EnvEntry>[]
  callStack: { env: Record<string, EnvEntry>[] }[]
  /** The full MemoryManager — call .findAllocation(), .readScalar(), .space.version etc. */
  memory: MemoryManager
  stdout: string
  stdoutDecoder?: TextDecoder
  /** Static storage for string literals, keyed by source offset within this run. */
  stringLiterals: Map<number, { base: number, node: SyntaxNode }>
  currentNode?: SyntaxNode
  /** A caller can span several steps while a callee runs. */
  trace?: { statement: CppAccess[], step: CppAccess[] }
  /** Set by breakpoint() builtin — signals play mode to pause */
  hitBreakpoint?: boolean
  /**
   * Byte order used by subsequent scalar reads/writes. Toggling this at
   * runtime triggers a byte-swap of every existing scalar in the arena.
   */
  endianness: 'le' | 'be'
}

export class InterpreterError extends Error {
  constructor(
    message: string,
    public node?: SyntaxNode,
    public kind: 'parse' | 'runtime' | 'unsupported' | 'type' = 'runtime',
  ) {
    super(message)
    this.name = 'InterpreterError'
  }
}

export class NullPointerError extends InterpreterError {
  constructor(node?: SyntaxNode) {
    super('Null pointer dereference', node, 'runtime')
    this.name = 'NullPointerError'
  }
}

export class UseAfterFreeError extends InterpreterError {
  constructor(address: number, node?: SyntaxNode) {
    super(`Use after free: address ${address}`, node, 'runtime')
    this.name = 'UseAfterFreeError'
  }
}

export class StackOverflowError extends InterpreterError {
  constructor(message: string, node?: SyntaxNode) {
    super(message, node, 'runtime')
    this.name = 'StackOverflowError'
  }
}

export class UnsupportedError extends InterpreterError {
  constructor(feature: string, node?: SyntaxNode) {
    super(`Unsupported: ${feature}`, node, 'unsupported')
    this.name = 'UnsupportedError'
  }
}
