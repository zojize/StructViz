import type { SourceLocation } from './adapter'
import type { EffectTarget } from './effects'
import type { Loc } from './values'

/** One-based source coordinates; end is exclusive. No parser/editor objects. */
export interface SourceRange {
  startLine: number
  startColumn: number
  endLine: number
  endColumn: number
  wholeLine?: boolean
}

export interface SourceContext {
  range: SourceRange | null
  availability: 'user' | 'foreign' | 'none'
  /** Operand ranges of the displayed statement when the producer can trace them. */
  accesses?: { reads: readonly SourceRange[], writes: readonly SourceRange[] }
  /** Keep the final instruction highlighted after a machine halts. */
  highlightWhenHalted?: boolean
  /** Place foreign instructions after this source line, or before the file at zero. */
  anchorLine?: number
  functionLine?: number
  label?: string
}

export interface SourceLens {
  current: () => SourceContext
  occurrences: (loc: Loc) => readonly SourceRange[]
  statement: () => { reads: readonly EffectTarget[], writes: readonly EffectTarget[] }
  errorRange: (at: SourceLocation | null) => SourceRange | null
}
