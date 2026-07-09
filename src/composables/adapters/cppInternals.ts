// src/composables/adapters/cppInternals.ts
import type { InjectionKey } from 'vue'
import type { InterpreterContext } from '../interpreter/types'
import { inject, provide } from 'vue'

/**
 * TRANSITIONAL escape hatch for UI that still reads the cpp interpreter
 * directly (DS view, FieldTable, statement addressing, endianness). Each
 * member's consumers are burned down by the values/memory lenses in later
 * tasks; when the list hits zero this file is deleted.
 * Null when the active language has no cpp interpreter (MIPS).
 */
export interface CppInternals {
  readonly context: Readonly<InterpreterContext>
  setEndianness: (e: 'le' | 'be') => void
}

const KEY: InjectionKey<CppInternals | null> = Symbol('cpp-internals')
export function provideCppInternals(v: CppInternals | null): void {
  provide(KEY, v)
}
export function useCppInternals(): CppInternals | null {
  return inject(KEY, null)
}
