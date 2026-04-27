// src/composables/adapters/types.ts
import type { LayoutNode } from '../interpreter/layout'
import type { Allocation, CppType, MemoryRegion } from '../interpreter/types'

/** 1-based source location. column / length absent ⇒ whole-line highlight. */
export interface SourceLocation {
  line: number
  column?: number
  length?: number
}

export interface Frame {
  id: number
  fnName: string
  callSite: SourceLocation | null
}

export interface AdapterError {
  kind: 'parse' | 'runtime' | 'unsupported'
  message: string
  at: SourceLocation | null
}

export interface AdapterFeatures {
  semanticClass: 'byte-addressable' | 'reference-object'
  byteLevelMemory: boolean
  registers: boolean
  refcount: boolean
  taggedValues: boolean
  breakpoints: boolean
  sourceLocations: boolean
}

export interface AdapterState {
  halted: boolean
  currentLocation: SourceLocation | null
  stdout: string
  error: AdapterError | null
  frames: readonly Frame[]
  allocations: ReadonlyMap<number, Allocation>
}

export interface StepResult {
  done: boolean
  hitBreakpoint: boolean
}

/**
 * Read-side query interface. Byte-backend adapters pass through to MemoryManager;
 *  others answer from their own state.
 */
export interface AdapterQuery {
  readByte: (address: number) => number | null
  isByteWritten: (address: number) => boolean
  findAllocation: (address: number) => Allocation | null
  describeByte: (address: number) => {
    allocation: Allocation
    path: (string | number)[]
    leafType: CppType
    isPadding: boolean
    leafBase: number
    leafSize: number
  } | null
  readRegister: (name: string) => number
}

interface BaseEvent {
  seq: number
  at: SourceLocation | null
}

export interface StepEvent extends BaseEvent { kind: 'step' }
export interface AllocEvent extends BaseEvent {
  kind: 'alloc'
  id: number
  region: MemoryRegion
  layout: LayoutNode
  base: number | null
  name?: string
}
export interface FreeEvent extends BaseEvent {
  kind: 'free'
  id: number
  reason: 'explicit' | 'scope-exit' | 'gc-zero-refcount' | 'gc-cycle' | 'register-overwrite'
}
export interface WriteEvent extends BaseEvent {
  kind: 'write'
  target:
    | { kind: 'byte', address: number, length: number }
    | { kind: 'register', name: string }
    | { kind: 'field', allocId: number, path: (string | number)[] }
  type?: CppType
}
export interface RefEvent extends BaseEvent {
  kind: 'ref'
  from:
    | { kind: 'byte', address: number }
    | { kind: 'register', name: string }
    | { kind: 'field', allocId: number, path: (string | number)[] }
  toAllocId: number | null
}
export interface RefcountEvent extends BaseEvent {
  kind: 'refcount'
  allocId: number
  delta: 1 | -1
  newValue: number
  reachedZero: boolean
}
export interface ScopeEvent extends BaseEvent {
  kind: 'scope-enter' | 'scope-exit'
  frameId: number
}
export interface CallEvent extends BaseEvent {
  kind: 'call'
  frameId: number
  fnName: string
  args?: { name: string, allocId?: number, value?: unknown }[]
}
export interface ReturnEvent extends BaseEvent {
  kind: 'return'
  frameId: number
  value?: unknown
}
export interface StdoutEvent extends BaseEvent { kind: 'stdout', text: string }
export interface HaltEvent extends BaseEvent {
  kind: 'halt'
  reason: 'exit' | 'main-return' | 'unhandled-exception'
  exitCode?: number
}
export interface ErrorEvent extends BaseEvent {
  kind: 'error'
  errorKind: 'parse' | 'runtime' | 'unsupported'
  message: string
}

export type AdapterEvent
  = | StepEvent | AllocEvent | FreeEvent | WriteEvent | RefEvent
    | RefcountEvent | ScopeEvent | CallEvent | ReturnEvent
    | StdoutEvent | HaltEvent | ErrorEvent

/** v1 contract version. Bumped on schema-breaking changes. */
export const CONTRACT_VERSION = 1

export interface AdapterHandle {
  readonly id: string
  readonly contractVersion: number
  readonly features: Readonly<AdapterFeatures>
  readonly state: Readonly<AdapterState>
  readonly version: any // Ref<number> or similar reactive value
  readonly recentEvents: any // Ref<AdapterEvent[]> or similar reactive value
  readonly query: AdapterQuery
  init: () => void
  step: () => StepResult
  reset: () => void
  dispose: () => void
}

/** Bound for the recent-events ring buffer; older events are evicted. */
export const EVENT_LOG_LIMIT = 256
