import type { Loc } from './values'

export type EffectTarget
  = | { kind: 'byte', address: number, length: number }
    | { kind: 'register', name: string }
    | { kind: 'value', loc: Loc, path?: readonly (string | number)[] }

/**
 * Complete latest operation, independent of the bounded event history.
 * Empty arrays mean no effects reported, not proof that none occurred.
 * Writes are observed stores; changes are inferred value differences.
 * A value path is relative to loc; omitted/empty refers to loc itself.
 * A failed step publishes its partial effects; init/reset clear them.
 */
export interface StepEffects {
  readonly reads: readonly EffectTarget[]
  readonly writes: readonly EffectTarget[]
  readonly changes: readonly EffectTarget[]
}
