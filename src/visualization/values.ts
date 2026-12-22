import type { Loc, ValueNode, ValueScope, ValuesLens } from '~/language-support/contract/values'

/** A pending return is inspectable alongside locals, without inventing a variable. */
export function scopeEntries(scope: ValueScope): readonly ValueNode[] {
  return scope.returnValue ? [scope.returnValue, ...scope.bindings] : scope.bindings
}

export interface PointerArrow {
  source: Loc
  sourceSize: number
  target: Loc
}

function formatAddr(addr: number): string {
  return `0x${addr.toString(16).padStart(3, '0')}`
}

/**
 * Render a Loc for display: hex when byte-backed, the raw key otherwise
 *  (object producers mint synthetic keys like '#7' that ARE the honest
 *  display — never fabricate an address for them). Subsumes the old
 *  exported `formatAddr` (now module-private) — every display site takes
 *  the Loc, not a raw number.
 */
export function formatLoc(loc: Loc): string {
  return loc.address !== null ? formatAddr(loc.address) : loc.key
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
 * Resolve the value at `where` to the pointer arrow it represents, or null
 *  when it isn't part of a live pointer scalar (padding, dead/absent
 *  allocation, non-pointer leaf). A thin wrapper over the values lens:
 *  `at()` finds the owning leaf and `arrowOf` yields the Loc-keyed glue
 *  arrow (total function — never throws). Raw numbers remain accepted as
 *  the byte-grid affordance (byte producers only). `null` lens (MIPS)
 *  yields no arrow. Shared by ByteMap (hover sync), MemoryMap (pinned
 *  arrows), and DataStructureView (DS-view arrow / pointer-card hover).
 */
export function resolvePointerArrow(lens: ValuesLens | null, where: Loc | number): PointerArrow | null {
  const node: ValueNode | null = lens?.at(where) ?? null
  if (!node)
    return null
  return arrowOf(node)
}

/**
 * Build a highlight-glue arrow from a pointer node.
 *
 * Loc-native (design §4 migration complete): the arrow carries the pointer
 *  leaf's own Loc and the pre-resolved target Loc, so addressless producers
 *  participate with no numeric detour. Byte-view consumers that need
 *  geometry (scroll-to-target) read `target.address` and skip when null.
 *  Null when the node isn't a pointer or its pointer view is unreadable.
 */
export function arrowOf(n: ValueNode): PointerArrow | null {
  const pointer = n.pointer
  if (!pointer || pointer.isNull)
    return null
  return { source: n.loc, sourceSize: n.size, target: pointer.target }
}
