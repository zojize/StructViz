import type { ValueDisplayHint } from './display'

/**
 * Opaque identity for a value's location — the currency shared between the
 * values lens and the highlight/arrow glue.
 *
 * INVARIANTS
 *  - Two Locs denote the same location iff `a.key === b.key`. Compare, Set,
 *    Map, and DOM-anchor on `key`; never on `address`.
 *  - `key` is stable across steps for a fixed value identity (same field of
 *    the same allocation/object keeps its key), making selections, arrows,
 *    and future diff/watch features survive stepping.
 *  - Byte producers set `key = address.toString(16)` and `address` — the
 *    byte grid and the value tree share one key space by construction.
 *  - Object producers set `address = null` and mint synthetic keys
 *    ('#7', '#7.next'). They never fabricate numeric addresses.
 */
export interface Loc {
  readonly key: string
  readonly address: number | null
}

/**
 * Mint the byte-producer Loc for a numeric address (`key = hex(address)`,
 *  no 0x prefix). Every byte-view site that feeds a numeric address into the
 *  highlight/arrow glue goes through this, so the byte grid and the value
 *  tree stay in one key space by construction.
 */
export function byteLoc(address: number): Loc {
  return { key: address.toString(16), address }
}

/** Loc identity: two Locs denote the same location iff their keys match. */
export function sameLoc(a: Loc, b: Loc): boolean {
  return a.key === b.key
}

export type Scalar
  = | { tag: 'int' | 'char', value: number }
    | { tag: 'float', value: number }
    | { tag: 'bool', value: boolean }
    | { tag: 'string', value: string } // object-language only
    | { tag: 'undefined' } // object-language only

/** Pre-resolved, null-safe pointer/reference target. */
export interface PointerView {
  readonly target: Loc
  /**
   * Root node CONTAINING the target (the card an arrow should land on);
   *  null when null/dangling/freed — the dangling-arrow case.
   */
  readonly targetRoot: ValueNode | null
  /** Raw pointer word for byte producers; null for object refs. */
  readonly raw: number | null
  readonly isNull: boolean
}

/**
 * Display hints a producer may attach to a pointer edge (parsed from
 *  `@arrow-position` / `@arrow-color` / `@arrow-style` comments: cpp reads
 *  struct-field JSDoc, JS reads object-literal property comments).
 */
export interface EdgeHint {
  direction?: 'right' | 'left' | 'dynamic'
  color?: string
  style?: 'bezier' | 'straight' | 'horizontal' | 'orthogonal'
  fallbackStyle?: EdgeHint['style']
}

/**
 * Layout hint a producer may attach to a container ROOT (author-written via the
 *  `@viz-layout grid [cols]` comment vocabulary; see `parseLayoutAnnotation`).
 *  Absent `cols` = render nested rows (the children ARE the row arrays); explicit
 *  `cols` = chunk a flat array row-major into `cols`-wide rows. A hint, never a
 *  requirement — consumers ignore it if they don't lay out grids.
 */
export interface GridLayoutHint { kind: 'grid', cols?: number }

export interface ValueNode {
  readonly loc: Loc
  /**
   * Ready to render: variable name (roots), field name, "[i]", or type
   *  label for anonymous heap allocations. Callers never format.
   */
  readonly label: string
  readonly typeLabel: string // "int", "Node*", "int[4]"
  readonly kind:
    | 'int' | 'float' | 'char' | 'bool' | 'string'
    | 'pointer' | 'struct' | 'array' | 'undefined' | 'padding'
  /** Byte span (byte producers); 0 for object producers. */
  readonly size: number
  /**
   * Root nodes only: 'local' current frame, 'caller' outer frame (dimmed),
   *  'heap' anonymous allocation, 'global'.
   */
  readonly scope?: 'local' | 'caller' | 'heap' | 'global'
  /** Variable name for the editor bridge; null for anonymous. Roots only. */
  readonly varName?: string | null
  readonly live: boolean
  /** Decoded scalar for scalar kinds; undefined otherwise or on read error. */
  readonly scalar?: Scalar
  /** Pointer view for kind 'pointer'; undefined otherwise or on read error. */
  readonly pointer?: PointerView
  readonly hint?: EdgeHint // pointer nodes only, producer-optional
  /** Layout hint for container roots (producer-optional): render children as a 2D grid. */
  readonly layout?: GridLayoutHint
  /** Per-value layout defaults, resolved by the producer. */
  readonly displayHint?: ValueDisplayHint
  /** Ready-to-render value text ("42", "'A' (65)", "NULL"). "" for aggregates. */
  readonly display: string
  readonly path: readonly (string | number)[]
  /** Enclosing root (=== this for roots). */
  readonly root: ValueNode
  /** Child count without materializing children — "[1000]" stays cheap. */
  readonly arity: number
  /**
   * Direct children, lazily materialized, memoized per version. Struct
   *  fields in declaration order (padding interleaved as 'padding' nodes);
   *  array elements ascending. [] for leaves.
   */
  children: () => readonly ValueNode[]
  /**
   * Pre-order transitive walk excluding self. Lazy. Pointers are edges,
   *  NEVER children — this is what keeps every tree finite (see invariant).
   */
  descendants: () => Iterable<ValueNode>
}

export interface PointerEdge {
  readonly from: ValueNode // the pointer leaf (loc/size/path/hint)
  readonly to: Loc
  readonly dangling: boolean
}

/** Lexical scope/frame grouping. Bindings retain their own stable identities. */
export interface ValueScope {
  readonly key: string
  readonly label: string
  readonly kind: 'local' | 'caller' | 'global'
  readonly bindings: readonly ValueNode[]
  /** Result in transit to the caller while paused at a return. */
  readonly returnValue?: ValueNode
}

/** One live invocation, independent of how a language spells its location keys. */
export interface ValueScopeFrame {
  readonly key: string
  readonly label: string
  /** Short, distinct call name for a zoomed-out stack. */
  readonly compactLabel?: string
  /**
   * Lexical layers ordered outermost → innermost, excluding the shared global.
   * The module frame contains only entered top-level blocks. A call starts with
   * its parameter/body scope, followed by entered blocks. Empty live scopes stay
   * present; returning or leaving a block removes that scope from the chain.
   */
  readonly scopes: readonly ValueScope[]
}

/** Explicit execution and lexical nesting for scope-layer visualizations. */
export interface ValueScopeStack {
  /** The same global environment is visible from each frame; never cloned. */
  readonly global: ValueScope
  /** Module first, then live calls from oldest caller to youngest callee. */
  readonly frames: readonly ValueScopeFrame[]
  /** Null while uninitialized, finished, or halted by an error. */
  readonly activeFrameKey: string | null
  /** Innermost active layer, or global.key at module level; null if inactive. */
  readonly activeScopeKey: string | null
}

export interface ValuesLens {
  /** Presence enables the scope/object inspector; absent for byte/register producers. */
  scopes?: () => readonly ValueScope[]
  /** Optional explicit frame/layer relationships; keys are opaque to consumers. */
  scopeStack?: () => ValueScopeStack
  /**
   * Top-level forest: innermost-frame locals, then caller frames (dimmed),
   *  then heap by ascending base. Sub-allocations excluded. Dead excluded.
   */
  roots: () => readonly ValueNode[]
  /**
   * Leaf owning `where`. A raw number is accepted from byte-grid clicks
   *  (byte producers only; object producers return null for numbers).
   *  Returns null when nothing live owns it. Never throws.
   */
  at: (where: Loc | number) => ValueNode | null
  /**
   * Every live pointer/ref edge, memoized per version. Replaces three
   *  hand-rolled layout walks.
   */
  pointers: () => readonly PointerEdge[]
  /**
   * Pointer leaves whose target's owning root contains `where` ("referenced
   *  by"). Memoized inverted index over pointers().
   */
  referrersOf: (where: Loc | number) => readonly ValueNode[]
}
