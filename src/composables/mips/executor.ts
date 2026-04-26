// src/composables/mips/executor.ts
import type { MemoryManager } from '../interpreter/memory'
import type { MipsContext, MipsInstruction } from './types'
import { MipsRuntimeError } from './types'

/** Execute one instruction. Mutates context.pc and registers. */
export function stepMips(context: MipsContext, mem: MemoryManager): void {
  if (context.halted)
    return
  if (!context.program)
    throw new Error('No program loaded')

  const instrs = context.program.instructions
  if (context.pc < 0 || context.pc >= instrs.length) {
    context.halted = true
    return
  }
  const instr = instrs[context.pc]
  context.currentLine = instr.line
  executeInstruction(instr, context, mem)
}

function toI32(n: number): number {
  return n | 0
}

function executeInstruction(instr: MipsInstruction, ctx: MipsContext, mem: MemoryManager): void {
  switch (instr.op) {
    case 'add': {
      const rs = mem.readRegister(instr.rs)
      const rt = mem.readRegister(instr.rt)
      mem.writeRegister(instr.rd, toI32(rs + rt))
      ctx.pc += 1
      return
    }
    case 'sub': {
      const rs = mem.readRegister(instr.rs)
      const rt = mem.readRegister(instr.rt)
      mem.writeRegister(instr.rd, toI32(rs - rt))
      ctx.pc += 1
      return
    }
    case 'addi': {
      const rs = mem.readRegister(instr.rs)
      mem.writeRegister(instr.rt, toI32(rs + instr.imm))
      ctx.pc += 1
      return
    }
    default:
      throw new MipsRuntimeError(`Unimplemented opcode: ${instr.op}`, ctx.pc, instr.line)
  }
}
