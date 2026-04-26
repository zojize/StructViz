// src/composables/mips/registers.ts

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
