// Language-neutral parser for the `@arrow-*` JSDoc annotation vocabulary that
// drives pointer-visualization hints. Any interpreter (cpp, JS, …) that wants
// to surface author-written arrow hints parses comment text through here —
// this module knows nothing about any particular language's AST or types, so
// depending on it never creates a cross-interpreter coupling.

import type { GridLayoutHint } from '../language-support/contract/values'

const positionRe = /@arrow-position\s+(right|left|dynamic)/
const colorRe = /@arrow-color\s+([^\s*]+)/
const styleRe = /@arrow-style\s+(bezier|straight|horizontal|orthogonal)/
const fallbackStyleRe = /@arrow-fallback-style\s+(bezier|straight|orthogonal)/
const anchorRe = /@arrow-anchor\s+(center|closest)/
const sizeRe = /@arrow-size\s+(\d+)/
const layoutGridRe = /@viz-layout\s+grid(?:\s+(\d+))?/

/** Field-level `@arrow-*` annotations parsed from a JSDoc comment. */
export interface ArrowFieldMeta {
  direction: 'right' | 'left' | 'dynamic'
  color?: string
  style?: 'bezier' | 'straight' | 'horizontal' | 'orthogonal'
  fallbackStyle?: 'bezier' | 'straight' | 'orthogonal'
}

/** Struct-level `@arrow-*` annotations parsed from a JSDoc comment. */
export interface StructAnnotations {
  arrowAnchor?: 'center' | 'closest'
  arrowSize?: number
}

/** Extract field-level `@arrow-*` annotations from a comment string */
export function parseFieldAnnotations(comment: string): ArrowFieldMeta | null {
  const meta: Partial<ArrowFieldMeta> = {}
  let found = false

  const posMatch = comment.match(positionRe)
  if (posMatch) {
    meta.direction = posMatch[1] as ArrowFieldMeta['direction']
    found = true
  }

  const colorMatch = comment.match(colorRe)
  if (colorMatch) {
    meta.color = colorMatch[1]
    found = true
  }

  const styleMatch = comment.match(styleRe)
  if (styleMatch) {
    meta.style = styleMatch[1] as ArrowFieldMeta['style']
    found = true
  }

  const fallbackMatch = comment.match(fallbackStyleRe)
  if (fallbackMatch) {
    meta.fallbackStyle = fallbackMatch[1] as ArrowFieldMeta['fallbackStyle']
    found = true
  }

  if (!found)
    return null
  return {
    direction: meta.direction ?? 'right',
    ...meta.color && { color: meta.color },
    ...meta.style && { style: meta.style },
    ...meta.fallbackStyle && { fallbackStyle: meta.fallbackStyle },
  }
}

/** Extract struct-level `@arrow-*` annotations from a comment string */
export function parseStructAnnotations(comment: string): StructAnnotations | null {
  const meta: StructAnnotations = {}
  let found = false

  const anchorMatch = comment.match(anchorRe)
  if (anchorMatch) {
    meta.arrowAnchor = anchorMatch[1] as StructAnnotations['arrowAnchor']
    found = true
  }

  const sizeMatch = comment.match(sizeRe)
  if (sizeMatch) {
    meta.arrowSize = Number(sizeMatch[1])
    found = true
  }

  return found ? meta : null
}

/**
 * Extract a `@viz-layout grid [cols]` container-layout hint from a comment.
 * `grid` alone → nested rows (the children are the row arrays); `grid N` (N ≥ 1)
 * → chunk a flat array row-major into N-wide rows. `grid 0` (or any non-positive
 * count) drops `cols` — a zero-width grid is meaningless, so it degrades to the
 * bare nested form rather than erroring. Returns null when no hint is present.
 */
export function parseLayoutAnnotation(comment: string): GridLayoutHint | null {
  const match = comment.match(layoutGridRe)
  if (!match)
    return null
  if (match[1] !== undefined) {
    const cols = Number(match[1])
    if (cols >= 1)
      return { kind: 'grid', cols }
  }
  return { kind: 'grid' }
}

// With 42 × 24 px cell spacing, these limits keep a flat grid of small
// values near 336 × 384 px at the canvas's minimum zoom (25%).
const MAX_GRID_COLUMNS = 32
const MAX_GRID_ROWS = 64

/** Span ends at the last stored slot. Trailing holes create no grid rows. */
export function boundedGridLayout(layout: GridLayoutHint | undefined, span: number): GridLayoutHint | undefined {
  const cols = layout?.cols
  if (cols === undefined)
    return layout
  if (!Number.isInteger(cols) || cols < 1 || cols > MAX_GRID_COLUMNS || span > cols * MAX_GRID_ROWS)
    return undefined
  return layout
}
