// src/composables/adapters/cppInternals.ts
import type { InjectionKey } from 'vue'
import type { InterpreterContext } from '../interpreter/types'
import { inject, provide } from 'vue'

/**
 * TRANSITIONAL escape hatch for UI that still reads the cpp interpreter
 * directly. After Task 4 the values lens absorbed every typed-value consumer;
 * the ONLY remaining injected reader is DataStructureView, which reads
 * `context.structMeta` (per-struct arrowAnchor / arrowSize) — display metadata
 * the values lens deliberately doesn't carry. Burn-down owner: a future
 * struct-display / layout lens; when that lands this file is deleted.
 *
 * (index.vue also holds `context` directly — NOT via this injection — for the
 * editor current-node highlight, useStatementAddresses, memoryDiff, and the
 * dev `__viz` pausedAt/endianness; those are separate survivors.)
 *
 * Null when the active language has no cpp interpreter (MIPS).
 */
export interface CppInternals {
  readonly context: Readonly<InterpreterContext>
}

const KEY: InjectionKey<CppInternals | null> = Symbol('cpp-internals')
export function provideCppInternals(v: CppInternals | null): void {
  provide(KEY, v)
}
export function useCppInternals(): CppInternals | null {
  return inject(KEY, null)
}
