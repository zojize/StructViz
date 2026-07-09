// src/composables/adapters/values.ts
import type { PointerArrow } from '../useHoverHighlight'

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
 * Display hints a producer may attach to a pointer edge (cpp reads these
 *  from struct-field JSDoc: @arrow-position, @arrow-color, @arrow-style).
 */
export interface EdgeHint {
  direction?: 'right' | 'left' | 'dynamic'
  color?: string
  style?: 'bezier' | 'straight' | 'horizontal' | 'orthogonal'
  fallbackStyle?: EdgeHint['style']
}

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

export interface ValuesLens {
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

/**
 * Build a highlight-glue arrow from a pointer node.
 *
 * Staged migration (design §4): returns numeric `{ source, sourceSize, target }`
 *  from `loc.address` while the glue is still number-keyed. After the key
 *  migration this returns Loc-based arrows. Null when the node isn't a live
 *  pointer or has no resolvable target address (object producers, read error).
 */
export function arrowOf(n: ValueNode): PointerArrow | null {
  const pointer = n.pointer
  if (!pointer)
    return null
  if (n.loc.address == null || pointer.target.address == null)
    return null
  return { source: n.loc.address, sourceSize: n.size, target: pointer.target.address }
}
