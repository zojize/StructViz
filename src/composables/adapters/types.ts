// src/composables/adapters/types.ts
import type { Ref } from 'vue'
import type { LayoutNode } from '../interpreter/layout'
import type { Allocation, CppPrimitiveType, CppType, MemoryRegion } from '../interpreter/types'
import type { ValuesLens } from './values'

/** A scalar type the adapter can decode in one shot — primitives + pointer types. */
export type ScalarType = CppPrimitiveType | { type: 'pointer', to: CppType }

/** 1-based source location. column / length absent ⇒ whole-line highlight. */
export interface SourceLocation {
  line: number
  column?: number
  length?: number
}

export interface AdapterError {
  kind: 'parse' | 'runtime' | 'unsupported'
  message: string
  at: SourceLocation | null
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
 * Display grouping + tooltip metadata for one register, one entry per
 *  register in `RegisterLens.info` (first-appearance `group` order defines
 *  section order).
 */
export interface RegisterInfo {
  /** Canonical display name, e.g. '$t0'. */
  name: string
  /** Hardware register number (0-31) when applicable. */
  number?: number
  /** Display grouping; first-appearance order defines section order. */
  group: 'result' | 'args' | 'temps' | 'saved' | 'special'
  /** One-line purpose shown as a tooltip, e.g. 'temporary (caller-saved)'. */
  purpose: string
}

/**
 * Core mandatory state (contract v2). Region/register metadata moved into
 *  their capability lenses; `frames` was removed (no producers). `pc` stays
 *  on core state per design §2.
 *
 *  `allocations` is a TRANSITIONAL survivor: the byte-overlay + pointer-
 *  enumeration consumers still read it per-adapter (empty for register
 *  machines, populated for cpp). It is absorbed by the values lens (Task 3)
 *  and deleted from core state in Task 4.
 */
export interface AdapterState {
  halted: boolean
  /**
   * Program counter as an address, or null when the language has no PC
   *  concept (cpp) or execution hasn't started.
   */
  pc: number | null
  currentLocation: SourceLocation | null
  stdout: string
  error: AdapterError | null
  allocations: ReadonlyMap<number, Allocation>
}

export interface StepResult {
  done: boolean
  hitBreakpoint: boolean
}

// ---- Capability lenses (design §2.1) ----

/**
 * Byte view, endianness. `readByte`/`isByteWritten` self-tap the adapter
 *  version so callers track reactivity without a manual `version` read.
 */
export interface MemoryLens {
  readonly regions: readonly MemoryRegionView[]
  readByte: (address: number) => number | null
  isByteWritten: (address: number) => boolean
  /** 'switchable' shows the LE/BE toggle; fixed values show a static chip. */
  readonly endianness: 'le' | 'be' | 'switchable'
  setEndianness?: (e: 'le' | 'be') => void // present iff 'switchable'
  readonly currentEndianness: 'le' | 'be'
}

/** Register pane. `info` is authoritative (names derive from `info[].name`). */
export interface RegisterLens {
  readonly info: readonly RegisterInfo[]
  read: (name: string) => number
}

/** Disassembly pane + foreign-code zone widget. */
export interface DisassemblyLens {
  at: (address: number) => string | null
  window: (pc: number, before: number, after: number) => Array<{ address: number, text: string }>
}

/** Editor bridge + byte labels. Ships with cpp (Task 5); MIPS follows vendor work. */
export interface SymbolsLens {
  /** Nearest symbol at/below `address` with its offset, e.g. { name: 'arr', offset: 4 }. */
  nameAt: (address: number) => { name: string, offset: number } | null
  addrOf: (name: string) => number | null
}

/**
 * TRANSITIONAL read-side query surface. The typed reads (`findAllocation`,
 *  `describeByte`, `readScalar`) are absorbed by the values lens (Task 3) and
 *  this surface is dissolved in Task 4; `readByte`/`isByteWritten` mirror the
 *  memory lens until their consumers migrate. Register + disassembly reads
 *  moved onto their lenses.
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
  /**
   * Read a scalar value (primitive or pointer) from memory. Throws on
   *  null pointer, OOB, or use-after-free. Adapters that don't expose
   *  a typed memory model may throw `unsupported`.
   */
  readScalar: (address: number, type: ScalarType) => number | boolean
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
    | RefcountEvent | StdoutEvent | HaltEvent | ErrorEvent

/** Contract version. Bumped on schema-breaking changes. */
export const CONTRACT_VERSION = 2

export interface AdapterHandle {
  readonly id: string
  readonly contractVersion: 2

  // ---- core (mandatory) ----
  readonly state: Readonly<AdapterState>
  readonly version: Readonly<Ref<number>>
  readonly recentEvents: Readonly<Ref<readonly AdapterEvent[]>>

  // ---- capability lenses (each nullable; null = capability absent) ----
  readonly memory: MemoryLens | null
  readonly registers: RegisterLens | null
  readonly disassembly: DisassemblyLens | null
  readonly symbols: SymbolsLens | null
  /** DS view, FieldTable, pointer arrows. null = capability absent (jsspim). */
  readonly values: ValuesLens | null

  // ---- transitional (dissolved into the values lens in Task 4) ----
  readonly query: AdapterQuery

  init: () => void
  step: () => StepResult
  reset: () => void
  dispose: () => void
}

/** Bound for the recent-events ring buffer; older events are evicted. */
export const EVENT_LOG_LIMIT = 256
