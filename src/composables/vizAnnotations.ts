// Language-neutral parser for the `@arrow-*` JSDoc annotation vocabulary that
// drives pointer-visualization hints. Any interpreter (cpp, JS, …) that wants
// to surface author-written arrow hints parses comment text through here —
// this module knows nothing about any particular language's AST or types, so
// depending on it never creates a cross-interpreter coupling.

const positionRe = /@arrow-position\s+(right|left|dynamic)/
const colorRe = /@arrow-color\s+([^\s*]+)/
const styleRe = /@arrow-style\s+(bezier|straight|horizontal|orthogonal)/
const fallbackStyleRe = /@arrow-fallback-style\s+(bezier|straight|orthogonal)/
const anchorRe = /@arrow-anchor\s+(center|closest)/
const sizeRe = /@arrow-size\s+(\d+)/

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
