// src/composables/mips/types.ts
import type { MipsRegister } from './registers'

/** A parsed MIPS instruction. Operands are pre-resolved (registers as names, immediates as numbers, branch targets as instruction indices). */
export type MipsInstruction
  = | { op: 'add' | 'sub' | 'and' | 'or' | 'xor' | 'slt', rd: MipsRegister, rs: MipsRegister, rt: MipsRegister, line: number }
    | { op: 'addi' | 'slti', rt: MipsRegister, rs: MipsRegister, imm: number, line: number }
    | { op: 'beq' | 'bne', rs: MipsRegister, rt: MipsRegister, target: number, line: number }
    | { op: 'j' | 'jal', target: number, line: number }
    | { op: 'jr', rs: MipsRegister, line: number }
    | { op: 'lw' | 'sw', rt: MipsRegister, base: MipsRegister, offset: number, line: number }
    | { op: 'syscall', line: number }

export interface ParsedProgram {
  instructions: MipsInstruction[]
  /** Map from label name to instruction index. */
  labels: Record<string, number>
  /** Source-line for each instruction (1-based, for error reporting and editor highlight). */
  sourceLines: number[]
}

export class MipsParseError extends Error {
  constructor(message: string, public line: number) {
    super(`${message} (line ${line})`)
    this.name = 'MipsParseError'
  }
}

export class MipsRuntimeError extends Error {
  constructor(message: string, public instructionIndex: number, public sourceLine: number) {
    super(`${message} at line ${sourceLine}`)
    this.name = 'MipsRuntimeError'
  }
}

/** Mirror of InterpreterContext but for MIPS. */
export interface MipsContext {
  program: ParsedProgram | undefined
  /** Instruction index of the next instruction to execute. */
  pc: number
  /** True after a syscall 10 (exit). */
  halted: boolean
  /** Output buffer from print syscalls. */
  stdout: string
  /** Used by index.vue to highlight current source line. */
  currentLine: number | undefined
  /** Bumped on init and after each step — reactive tap for views consuming memory/register state. */
  memoryVersion: number
}
