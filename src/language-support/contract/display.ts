export type FieldDirection = 'right' | 'left' | 'dynamic'
export type ArrowStyle = 'bezier' | 'straight' | 'horizontal' | 'orthogonal'
export type ArrowAnchor = 'center' | 'closest'

export interface ValueDisplayHint {
  /** Aggregate presentation without inferring semantics from a type name. */
  container?: 'instance' | 'mapping'
  arrowAnchor?: ArrowAnchor
  arrowSize?: number
}
