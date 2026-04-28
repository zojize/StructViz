// src/composables/mips/registers.ts
import type { MipsInstruction } from './types'

export const MIPS_REGISTERS = [
  '$zero',
  '$at',
  '$v0',
  '$v1',
  '$a0',
  '$a1',
  '$a2',
  '$a3',
  '$t0',
  '$t1',
  '$t2',
  '$t3',
  '$t4',
  '$t5',
  '$t6',
  '$t7',
  '$s0',
  '$s1',
  '$s2',
  '$s3',
  '$s4',
  '$s5',
  '$s6',
  '$s7',
  '$t8',
  '$t9',
  '$k0',
  '$k1',
  '$gp',
  '$sp',
  '$fp',
  '$ra',
] as const

export type MipsRegister = typeof MIPS_REGISTERS[number]

const REGISTER_SET = new Set<string>(MIPS_REGISTERS)

export function isMipsRegister(name: string): name is MipsRegister {
  return REGISTER_SET.has(name)
}

/**
 * Static analysis of a parsed MIPS instruction's register footprint. Used by
 * the adapter to emit per-step `ref`/`write` register events so consumers
 * (e.g. the register panel highlight) can light up the registers an
 * instruction touched without instrumenting the executor.
 *
 * `$zero` is filtered out of both lists — it's a constant; highlighting it
 * is just noise. Syscalls are conservative: we report `$v0` (always read,
 * carries the syscall number) but not `$a0..$a3` or the result write,
 * because those depend on the syscall code which isn't statically known.
 */
export function instructionAccess(instr: MipsInstruction): { reads: MipsRegister[], writes: MipsRegister[] } {
  const reads: MipsRegister[] = []
  const writes: MipsRegister[] = []
  switch (instr.op) {
    case 'add':
    case 'sub':
    case 'and':
    case 'or':
    case 'xor':
    case 'slt':
      reads.push(instr.rs, instr.rt)
      writes.push(instr.rd)
      break
    case 'addi':
    case 'slti':
      reads.push(instr.rs)
      writes.push(instr.rt)
      break
    case 'beq':
    case 'bne':
      reads.push(instr.rs, instr.rt)
      break
    case 'j':
      break
    case 'jal':
      writes.push('$ra')
      break
    case 'jr':
      reads.push(instr.rs)
      break
    case 'lw':
      reads.push(instr.base)
      writes.push(instr.rt)
      break
    case 'sw':
      reads.push(instr.rt, instr.base)
      break
    case 'syscall':
      reads.push('$v0')
      break
  }
  return {
    reads: reads.filter(r => r !== '$zero'),
    writes: writes.filter(r => r !== '$zero'),
  }
}
