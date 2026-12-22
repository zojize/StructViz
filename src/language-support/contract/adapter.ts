import type { Ref } from 'vue'
import type { StepEffects } from './effects'
import type { SourceLens } from './source'
import type { Loc, ValuesLens } from './values'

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
  /** Preferred initial scroll position; independent of the region's name. */
  initialAddress?: number
  scrollAnchor?: 'start' | 'end'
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
 *  on core state per design §2. The typed allocation map was absorbed by the
 *  values lens (`roots()`/`at()`) and deleted here in Task 4.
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
}

export interface StepResult {
  done: boolean
  hitBreakpoint: boolean
}

/**
 * Restorable positions in this run, in units of one public step(). Position
 * zero is initialized, before the first step. A halt or failed step also
 * occupies a position. A bounded history can advance its firstStep.
 */
export interface ExecutionHistory {
  readonly firstStep: number
  readonly position: number
  readonly lastStep: number
  /**
   * Restore a visited position in [firstStep, lastStep] and publish it once.
   * Ignore out-of-range, fractional and unchanged positions. The next step()
   * continues from the restored state. Asynchronous implementations keep the
   * current state visible until completion and discard aborted work.
   */
  seek: (step: number, signal?: AbortSignal) => void | Promise<void>
}

// ---- Capability lenses (design §2.1) ----

/**
 * Byte view, endianness. `readByte`/`isByteWritten` self-tap the adapter
 *  version so callers track reactivity without a manual `version` read.
 */
export interface MemoryLens {
  /** Non-interactive reserved bytes with producer-defined labels. */
  readonly reserved?: readonly { base: number, size: number, label: string }[]
  readonly regions: readonly MemoryRegionView[]
  readByte: (address: number) => number | null
  isByteWritten: (address: number) => boolean
  /**
   * True when the byte belongs to freed/dead storage the producer still
   *  tracks (cpp freed allocations). Drives the byte view's "dead" styling —
   *  values.at() correctly excludes dead storage (it answers "what LIVE value
   *  is here"), so byte-level death is a memory concern. Producers without
   *  the concept return false.
   */
  isByteDead: (address: number) => boolean
  /** 'switchable' shows the LE/BE toggle; fixed values show a static chip. */
  readonly endianness: 'le' | 'be' | 'switchable'
  setEndianness?: (e: 'le' | 'be') => void // present iff 'switchable'
  readonly currentEndianness: 'le' | 'be'
}

/** Register pane. */
export interface RegisterLens {
  /**
   * Authoritative register list (display names derive from `info[].name`).
   * Non-empty by contract — an adapter with a register file must describe
   * it; the register pane renders sections directly from this and has no
   * empty-state.
   */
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

interface BaseEvent {
  seq: number
  at: SourceLocation | null
}

export interface StepEvent extends BaseEvent { kind: 'step' }
/**
 * Language-neutral (design amendment, step 5 task B1): `loc` is the
 *  allocation/object's own Loc (byte producers: `byteLoc(base)`; object
 *  producers: their synthetic `#id` Loc), `null` when the producer can't
 *  resolve one. `sizeBytes` is byte producers only (undefined for object
 *  producers — "size" isn't honest vocabulary for a heap object).
 */
export interface AllocEvent extends BaseEvent {
  kind: 'alloc'
  id: number
  loc: Loc | null
  /**
   * Display label for the new value — a source variable name when one
   *  binds it at creation, else a type-ish label ("Object", "Array[3]").
   *  Purely presentational; identity lives in `id`/`loc`.
   */
  label?: string
  sizeBytes?: number
}
export interface FreeEvent extends BaseEvent {
  kind: 'free'
  id: number
  /**
   * 'gc-unreachable' = a tracing (mark-and-sweep) collector reclaimed the
   *  value because no root reaches it — the JS producer's reason. The
   *  refcount reasons ('gc-zero-refcount' / 'gc-cycle') stay reserved for
   *  a future refcounting visualization; a producer emits one family or
   *  the other, never both for the same collection model.
   */
  reason: 'explicit' | 'scope-exit' | 'gc-zero-refcount' | 'gc-cycle' | 'register-overwrite' | 'gc-unreachable'
}
/**
 * Field targets: `loc` is the CONTAINING allocation/object's Loc (the same
 *  identity AllocEvent carried), and `path` walks from there to the written
 *  field — mirroring ValueNode.path. It is NOT the field's own Loc.
 */
export interface WriteEvent extends BaseEvent {
  kind: 'write'
  target:
    | { kind: 'byte', address: number, length: number }
    | { kind: 'register', name: string }
    | { kind: 'field', loc: Loc, path: (string | number)[] }
}
/**
 * `from` field variant follows the WriteEvent convention: containing
 *  object's Loc + path to the reading field. `to` is the referenced
 *  value's own Loc (an object's `#id`), null when the read yielded no
 *  reference.
 */
export interface RefEvent extends BaseEvent {
  kind: 'ref'
  from:
    | { kind: 'byte', address: number }
    | { kind: 'register', name: string }
    | { kind: 'field', loc: Loc, path: (string | number)[] }
  to: Loc | null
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
export const CONTRACT_VERSION = 3

export interface AdapterHandle {
  readonly id: string
  readonly contractVersion: 3

  // ---- core (mandatory) ----
  readonly source: SourceLens | null
  readonly lastStep: Readonly<Ref<StepEffects>>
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
  /** Present when the runtime can revisit steps in the current program. */
  readonly history?: ExecutionHistory

  init: () => void
  step: () => StepResult
  reset: () => void
  dispose: () => void
}

/** Bound for the recent-events ring buffer; older events are evicted. */
export const EVENT_LOG_LIMIT = 256
