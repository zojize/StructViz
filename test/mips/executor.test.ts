import type { MipsContext } from '../../src/composables/mips/types'
import { describe, expect, it } from 'vitest'
import { createAddressSpace } from '../../src/composables/interpreter/memory'
import { stepMips } from '../../src/composables/mips/executor'
import { parseMips } from '../../src/composables/mips/parser'
import { MIPS_REGISTERS } from '../../src/composables/mips/registers'

function setup(source: string) {
  const mem = createAddressSpace()
  mem.initRegisters(MIPS_REGISTERS)
  const program = parseMips(source)
  const context: MipsContext = {
    program,
    pc: 0,
    halted: false,
    stdout: '',
    currentLine: undefined,
    memoryVersion: 0,
  }
  return { mem, context }
}

describe('mips executor — arithmetic', () => {
  it('add: $t0 = $t1 + $t2', () => {
    const { mem, context } = setup('add $t0, $t1, $t2')
    mem.writeRegister('$t1', 3)
    mem.writeRegister('$t2', 4)
    stepMips(context, mem)
    expect(mem.readRegister('$t0')).toBe(7)
    expect(context.pc).toBe(1)
  })

  it('addi: $t0 = $zero + 42', () => {
    const { mem, context } = setup('addi $t0, $zero, 42')
    stepMips(context, mem)
    expect(mem.readRegister('$t0')).toBe(42)
  })

  it('sub: handles negative result', () => {
    const { mem, context } = setup('sub $t0, $t1, $t2')
    mem.writeRegister('$t1', 5)
    mem.writeRegister('$t2', 9)
    stepMips(context, mem)
    expect(mem.readRegister('$t0')).toBe(-4)
  })

  it('overflow wraps to 32-bit signed', () => {
    const { mem, context } = setup('add $t0, $t1, $t2')
    mem.writeRegister('$t1', 0x7FFF_FFFF)
    mem.writeRegister('$t2', 1)
    stepMips(context, mem)
    expect(mem.readRegister('$t0')).toBe(-0x8000_0000)
  })
})

describe('mips executor — logic and compare', () => {
  it('and / or / xor compute bitwise ops', () => {
    const { mem, context } = setup('and $t0, $t1, $t2\nor $t3, $t1, $t2\nxor $t4, $t1, $t2')
    mem.writeRegister('$t1', 0b1100)
    mem.writeRegister('$t2', 0b1010)
    stepMips(context, mem)
    stepMips(context, mem)
    stepMips(context, mem)
    expect(mem.readRegister('$t0')).toBe(0b1000)
    expect(mem.readRegister('$t3')).toBe(0b1110)
    expect(mem.readRegister('$t4')).toBe(0b0110)
  })

  it('slt sets 1 when rs < rt, else 0', () => {
    const { mem, context } = setup('slt $t0, $t1, $t2\nslt $t3, $t2, $t1')
    mem.writeRegister('$t1', 3)
    mem.writeRegister('$t2', 7)
    stepMips(context, mem)
    stepMips(context, mem)
    expect(mem.readRegister('$t0')).toBe(1)
    expect(mem.readRegister('$t3')).toBe(0)
  })

  it('slti compares against signed immediate', () => {
    const { mem, context } = setup('slti $t0, $t1, 5')
    mem.writeRegister('$t1', 3)
    stepMips(context, mem)
    expect(mem.readRegister('$t0')).toBe(1)
  })
})

describe('mips executor — control flow', () => {
  it('beq jumps when equal', () => {
    const { mem, context } = setup(`
      beq $t0, $t1, end
      addi $t2, $zero, 99
      end:
      addi $t3, $zero, 7
    `)
    stepMips(context, mem) // beq, jumps
    expect(context.pc).toBe(2)
    stepMips(context, mem) // executes the addi at end:
    expect(mem.readRegister('$t3')).toBe(7)
    expect(mem.readRegister('$t2')).toBe(0) // addi 99 was skipped
  })

  it('bne falls through when equal', () => {
    const { mem, context } = setup(`
      bne $t0, $t1, end
      addi $t2, $zero, 5
      end:
      addi $t3, $zero, 7
    `)
    stepMips(context, mem) // bne, doesn't jump
    expect(context.pc).toBe(1)
    stepMips(context, mem) // executes the addi 5
    expect(mem.readRegister('$t2')).toBe(5)
  })

  it('j jumps unconditionally', () => {
    const { mem, context } = setup(`
      j end
      addi $t0, $zero, 1
      end:
      addi $t1, $zero, 2
    `)
    stepMips(context, mem)
    expect(context.pc).toBe(2)
  })

  it('jal stores return address in $ra and jumps', () => {
    const { mem, context } = setup(`
      jal target
      addi $t0, $zero, 1
      target:
      addi $t1, $zero, 2
    `)
    stepMips(context, mem)
    expect(context.pc).toBe(2)
    expect(mem.readRegister('$ra')).toBe(1) // index of next instruction
  })

  it('jr jumps to address in register', () => {
    const { mem, context } = setup('jr $t0')
    mem.writeRegister('$t0', 0)
    stepMips(context, mem)
    expect(context.pc).toBe(0) // self-loop
  })
})

describe('mips executor — memory', () => {
  it('sw + lw round-trips a word', () => {
    const { mem, context } = setup(`
      sw $t0, 0($t1)
      lw $t2, 0($t1)
    `)
    mem.writeRegister('$t0', 0xDEADBEEF | 0)
    mem.writeRegister('$t1', 100) // base address — into the buffer
    stepMips(context, mem)
    stepMips(context, mem)
    expect(mem.readRegister('$t2')).toBe(0xDEADBEEF | 0)
  })

  it('lw uses signed offset', () => {
    const { mem, context } = setup(`
      sw $t0, 8($t1)
      lw $t2, 8($t1)
    `)
    mem.writeRegister('$t0', 42)
    mem.writeRegister('$t1', 100)
    stepMips(context, mem)
    stepMips(context, mem)
    expect(mem.readRegister('$t2')).toBe(42)
  })
})

describe('mips executor — syscalls', () => {
  it('syscall 10 sets halted', () => {
    const { mem, context } = setup(`
      addi $v0, $zero, 10
      syscall
    `)
    stepMips(context, mem)
    stepMips(context, mem)
    expect(context.halted).toBe(true)
  })

  it('syscall 1 prints integer in $a0 to stdout', () => {
    const { mem, context } = setup(`
      addi $v0, $zero, 1
      addi $a0, $zero, 42
      syscall
    `)
    stepMips(context, mem)
    stepMips(context, mem)
    stepMips(context, mem)
    expect(context.stdout).toBe('42')
  })
})
