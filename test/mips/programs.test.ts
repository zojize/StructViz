import type { MipsContext } from '../../src/composables/mips/types'
// test/mips/programs.test.ts
import { describe, expect, it } from 'vitest'
import { ref } from 'vue'
import { createAddressSpace } from '../../src/composables/interpreter/memory'
import { useMipsInterpreter } from '../../src/composables/mips'
import { stepMips } from '../../src/composables/mips/executor'
import { parseMips } from '../../src/composables/mips/parser'
import { MIPS_REGISTERS } from '../../src/composables/mips/registers'

function runToEnd(source: string, maxSteps = 500): MipsContext {
  const mem = createAddressSpace()
  mem.initRegisters(MIPS_REGISTERS)
  const program = parseMips(source)
  const context: MipsContext = { program, pc: 0, halted: false, stdout: '', currentLine: undefined, memoryVersion: 0 }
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
  it('array-sum: build [10,20,30,40,50] via sw, sum via lw, prints 150', () => {
    const ctx = runToEnd(`
      li   $s0, 100
      li   $t0, 0
      li   $t1, 5
fill:
      slt  $t2, $t0, $t1
      beq  $t2, $zero, sum_init
      addi $t3, $t0, 1
      add  $t5, $zero, $zero
      add  $t5, $t5, $t3
      add  $t5, $t5, $t3
      add  $t5, $t5, $t3
      add  $t5, $t5, $t3
      add  $t5, $t5, $t3
      add  $t5, $t5, $t3
      add  $t5, $t5, $t3
      add  $t5, $t5, $t3
      add  $t5, $t5, $t3
      add  $t5, $t5, $t3
      add  $t6, $t0, $t0
      add  $t6, $t6, $t6
      add  $t7, $s0, $t6
      sw   $t5, 0($t7)
      addi $t0, $t0, 1
      j    fill
sum_init:
      li   $t0, 0
      li   $s1, 0
sum_loop:
      slt  $t2, $t0, $t1
      beq  $t2, $zero, done
      add  $t6, $t0, $t0
      add  $t6, $t6, $t6
      add  $t7, $s0, $t6
      lw   $t8, 0($t7)
      add  $s1, $s1, $t8
      addi $t0, $t0, 1
      j    sum_loop
done:
      move $a0, $s1
      li   $v0, 1
      syscall
      li   $v0, 10
      syscall
    `, 5000)
    expect(ctx.stdout).toBe('150')
    expect(ctx.halted).toBe(true)
  })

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

describe('useMipsInterpreter composable', () => {
  it('runs sum 1..10 via the public composable surface', () => {
    const source = ref(`
      li $t0, 0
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
    const m = useMipsInterpreter(source)
    m.init()
    let n = 0
    while (m.isActive.value && n < 1000) {
      m.step()
      n++
    }
    expect(m.context.halted).toBe(true)
    expect(m.context.stdout).toBe('55')
  })

  it('init captures parse errors without throwing', () => {
    const m = useMipsInterpreter('frob $t0, $t1, $t2')
    m.init()
    expect(m.isActive.value).toBe(false)
    expect(m.error.value?.message).toMatch(/unknown opcode/i)
  })
})
