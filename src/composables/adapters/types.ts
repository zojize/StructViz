// src/composables/adapters/types.ts
import type { Ref } from 'vue'
import type { LayoutNode } from '../interpreter/layout'
import type { Allocation, CppPrimitiveType, CppType, MemoryRegion } from '../interpreter/types'

/** A scalar type the adapter can decode in one shot — primitives + pointer types. */
export type ScalarType = CppPrimitiveType | { type: 'pointer', to: CppType }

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

/**
 * A contiguous span of memory the adapter wants surfaced in the byte view.
 * Adapters declare these to drive the byte-level UI without committing to
 * a single flat buffer — JsSpim's 4GB MIPS layout is exposed as two
 * regions (data + stack) instead of a 4GB array.
 */
export interface MemoryRegionView {
  /**
   * Stable identifier across re-renders. Used as Vue keys for per-region
   *  UI (column headers, dropdown entries, etc).
   */
  id: string
  /** Inclusive base address. */
  base: number
  /** Region size in bytes. */
  size: number
  /**
   * Human-readable label shown in headers / dropdowns (e.g. "memory",
   *  ".data", "stack").
   */
  label: string
  /**
   * True when the region was discovered via a write to an address outside
   *  any pre-declared region (auto-allocated). UIs may surface these
   *  separately — e.g. via a "jump to" menu rather than a sticky column.
   */
  auto?: boolean
  /**
   * Address of the first non-zero byte. Auto-allocated regions pad some
   *  context bytes before the first hit; the UI scrolls here so the user
   *  lands on the meaningful content rather than the empty padding rows.
   *  Pre-declared regions can leave this undefined.
   */
  firstContentAddress?: number
}

/**
 * Display grouping + tooltip metadata for one register, index-aligned
 *  with `AdapterState.registerNames`.
 */
export interface RegisterInfo {
  /** Canonical display name, e.g. '$t0'. Matches registerNames order. */
  name: string
  /** Hardware register number (0-31) when applicable. */
  number?: number
  /** Display grouping; first-appearance order defines section order. */
  group: 'result' | 'args' | 'temps' | 'saved' | 'special'
  /** One-line purpose shown as a tooltip, e.g. 'temporary (caller-saved)'. */
  purpose: string
}

export interface AdapterState {
  halted: boolean
  currentLocation: SourceLocation | null
  stdout: string
  error: AdapterError | null
  frames: readonly Frame[]
  allocations: ReadonlyMap<number, Allocation>
  /**
   * Active memory regions (pre-declared static regions plus any
   *  auto-allocated ones). Ordering is significant: pre-declared regions
   *  come first, in adapter-defined order.
   */
  memoryRegions: readonly MemoryRegionView[]
  /**
   * Register names declared by the adapter. Empty for languages without
   *  a register file (cpp); MIPS variants list `$zero..$ra`. The UI uses
   *  `length > 0` to gate the register column.
   */
  registerNames: readonly string[]
  /**
   * Program counter as an address, or null when the language has no PC
   *  concept (cpp) or execution hasn't started.
   */
  pc: number | null
  /**
   * Register metadata for grouped display, index-aligned with
   *  registerNames. Empty for languages without a register file.
   */
  registerInfo: readonly RegisterInfo[]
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
  /**
   * Read a scalar value (primitive or pointer) from memory. Throws on
   *  null pointer, OOB, or use-after-free. Adapters that don't expose
   *  a typed memory model may throw `unsupported`.
   */
  readScalar: (address: number, type: ScalarType) => number | boolean
  /**
   * Disassembly text for the instruction at `address`, or null when the
   *  adapter doesn't expose disassembly at all (cpp). Used
   *  by the foreign-code zone widget to show what the kernel exception
   *  handler / startup trap is doing when execution leaves user code.
   */
  disassembleAt?: (address: number) => string | null
  /**
   * A window of `[address, text]` entries around `pc`: up to `before`
   *  entries from sorted addresses < pc, the entry at pc (if present),
   *  and up to `after` entries with addresses > pc. Useful for rendering
   *  a few lines of context. Returns `null` for adapters without a
   *  disassembly listing.
   */
  disassembleWindow?: (pc: number, before: number, after: number) => Array<{ address: number, text: string }> | null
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
  readonly version: Readonly<Ref<number>>
  readonly recentEvents: Readonly<Ref<readonly AdapterEvent[]>>
  readonly query: AdapterQuery
  init: () => void
  step: () => StepResult
  reset: () => void
  dispose: () => void
}

/** Bound for the recent-events ring buffer; older events are evicted. */
export const EVENT_LOG_LIMIT = 256
