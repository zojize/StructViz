import type { MipsContext } from '../../src/composables/mips/types'
// test/mips/programs.test.ts
import { describe, expect, it } from 'vitest'
import { createAddressSpace } from '../../src/composables/interpreter/memory'
import { stepMips } from '../../src/composables/mips/executor'
import { parseMips } from '../../src/composables/mips/parser'
import { MIPS_REGISTERS } from '../../src/composables/mips/registers'

function runToEnd(source: string, maxSteps = 500): MipsContext {
  const mem = createAddressSpace()
  mem.initRegisters(MIPS_REGISTERS)
  const program = parseMips(source)
  const context: MipsContext = { program, pc: 0, halted: false, stdout: '', currentLine: undefined }
  let n = 0
  while (!context.halted && n < maxSteps) {
    stepMips(context, mem)
    n++
  }
  if (n === maxSteps)
    throw new Error('Did not halt within step budget')
  return context
}

describe('mips programs', () => {
  it('sum 1..10 prints 55', () => {
    const ctx = runToEnd(`
      # i = 1, sum = 0, n = 10
      li $t0, 1
      li $t1, 0
      li $t2, 10
      loop:
        slt $t3, $t2, $t0
        bne $t3, $zero, done
        add $t1, $t1, $t0
        addi $t0, $t0, 1
        j loop
      done:
        move $a0, $t1
        li $v0, 1
        syscall
        li $v0, 10
        syscall
    `)
    expect(ctx.stdout).toBe('55')
    expect(ctx.halted).toBe(true)
  })
})
