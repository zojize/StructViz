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
    case 'and': {
      mem.writeRegister(instr.rd, toI32(mem.readRegister(instr.rs) & mem.readRegister(instr.rt)))
      ctx.pc += 1
      return
    }
    case 'or': {
      mem.writeRegister(instr.rd, toI32(mem.readRegister(instr.rs) | mem.readRegister(instr.rt)))
      ctx.pc += 1
      return
    }
    case 'xor': {
      mem.writeRegister(instr.rd, toI32(mem.readRegister(instr.rs) ^ mem.readRegister(instr.rt)))
      ctx.pc += 1
      return
    }
    case 'slt': {
      const v = mem.readRegister(instr.rs) < mem.readRegister(instr.rt) ? 1 : 0
      mem.writeRegister(instr.rd, v)
      ctx.pc += 1
      return
    }
    case 'slti': {
      const v = mem.readRegister(instr.rs) < instr.imm ? 1 : 0
      mem.writeRegister(instr.rt, v)
      ctx.pc += 1
      return
    }
    case 'beq': {
      if (mem.readRegister(instr.rs) === mem.readRegister(instr.rt))
        ctx.pc = instr.target
      else
        ctx.pc += 1
      return
    }
    case 'bne': {
      if (mem.readRegister(instr.rs) !== mem.readRegister(instr.rt))
        ctx.pc = instr.target
      else
        ctx.pc += 1
      return
    }
    case 'j': {
      ctx.pc = instr.target
      return
    }
    case 'jal': {
      mem.writeRegister('$ra', ctx.pc + 1)
      ctx.pc = instr.target
      return
    }
    case 'jr': {
      ctx.pc = mem.readRegister(instr.rs)
      return
    }
    case 'lw': {
      const addr = mem.readRegister(instr.base) + instr.offset
      if (addr < 0 || addr + 4 > mem.space.buffer.length)
        throw new MipsRuntimeError(`lw out of bounds: ${addr}`, ctx.pc, instr.line)
      const v = mem.space.view.getInt32(addr, mem.getEndianness() === 'le')
      mem.writeRegister(instr.rt, v)
      ctx.pc += 1
      return
    }
    case 'sw': {
      const addr = mem.readRegister(instr.base) + instr.offset
      if (addr < 0 || addr + 4 > mem.space.buffer.length)
        throw new MipsRuntimeError(`sw out of bounds: ${addr}`, ctx.pc, instr.line)
      mem.space.view.setInt32(addr, mem.readRegister(instr.rt), mem.getEndianness() === 'le')
      // Mark these 4 bytes as written so the byte view styles them as alive
      // (independent of allocations — MIPS doesn't create one per sw).
      // markBytesWritten also bumps the reactive version internally.
      mem.markBytesWritten(addr, 4)
      ctx.pc += 1
      return
    }
    case 'syscall': {
      const v0 = mem.readRegister('$v0')
      switch (v0) {
        case 1: {
          const a0 = mem.readRegister('$a0')
          ctx.stdout += String(a0)
          break
        }
        case 10: {
          ctx.halted = true
          ctx.pc += 1
          return
        }
        default:
          throw new MipsRuntimeError(`Unsupported syscall: ${v0}`, ctx.pc, instr.line)
      }
      ctx.pc += 1
      return
    }
    default: {
      const unknown = instr as { op: string, line: number }
      throw new MipsRuntimeError(`Unimplemented opcode: ${unknown.op}`, ctx.pc, unknown.line)
    }
  }
}
