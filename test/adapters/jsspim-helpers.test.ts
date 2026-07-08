// test/adapters/jsspim-helpers.test.ts
import { describe, expect, it } from 'vitest'
import { diffRegisterWrites, filterSpimOutput, parseRegisterOperands } from '~/composables/adapters/jsspim-helpers'

describe('filterSpimOutput', () => {
  it('passes repeated ordinary program output through every time', () => {
    const seen = new Set<string>()
    expect(filterSpimOutput('5', seen)).toEqual(['5'])
    expect(filterSpimOutput('5', seen)).toEqual(['5'])
  })

  it('dedupes exception noise lines', () => {
    const seen = new Set<string>()
    const noise = '  Exception occurred at PC=0x00400024'
    expect(filterSpimOutput(noise, seen)).toEqual([noise])
    expect(filterSpimOutput(noise, seen)).toEqual([])
  })

  it('dedupes "Bad address" stderr-style noise', () => {
    const seen = new Set<string>()
    expect(filterSpimOutput('Bad address in data/stack read: 0x00000064', seen)).toHaveLength(1)
    expect(filterSpimOutput('Bad address in data/stack read: 0x00000064', seen)).toHaveLength(0)
  })

  it('drops html links, "Execution finished" banners, and blank lines', () => {
    const seen = new Set<string>()
    expect(filterSpimOutput('<a href="x">docs</a>\nExecution finished\n\n  \n', seen)).toEqual([])
  })

  it('preserves original indentation of kept lines', () => {
    const seen = new Set<string>()
    expect(filterSpimOutput('  hello', seen)).toEqual(['  hello'])
  })
})

const NAMES = ['$zero', '$at', '$v0', '$v1', '$a0', '$a1', '$a2', '$a3', '$t0', '$t1', '$t2', '$t3', '$t4', '$t5', '$t6', '$t7', '$s0', '$s1', '$s2', '$s3', '$s4', '$s5', '$s6', '$s7', '$t8', '$t9', '$k0', '$k1', '$gp', '$sp', '$fp', '$ra']

describe('diffRegisterWrites', () => {
  it('reports registers whose value changed', () => {
    const prev = Array.from<number>({ length: 32 }).fill(0)
    const next = [...prev]
    next[8] = 42 // $t0
    next[29] = -8 // $sp
    expect(diffRegisterWrites(prev, next, NAMES)).toEqual(['$t0', '$sp'])
  })

  it('never reports $zero (index 0)', () => {
    const prev = Array.from<number>({ length: 32 }).fill(0)
    const next = [...prev]
    next[0] = 7
    expect(diffRegisterWrites(prev, next, NAMES)).toEqual([])
  })
})

describe('parseRegisterOperands', () => {
  it('maps numeric register names through the name table', () => {
    const line = '[0x00400024] 0x01098020  add $16, $8, $9   ; 12: add $s0, $t0, $t1'
    expect(parseRegisterOperands(line, NAMES)).toEqual(['$s0', '$t0', '$t1'])
  })

  it('ignores registers in the source comment after ";"', () => {
    const line = '[0x00400020] 0x24080001  addiu $8, $0, 1  ; 5: li $t0, 1'
    expect(parseRegisterOperands(line, NAMES)).toEqual(['$t0', '$zero'])
  })

  it('handles memory-operand syntax', () => {
    const line = '[0x00400040] 0xaee80000  sw $8, 0($23)    ; 40: sw $t0, 0($s7)'
    expect(parseRegisterOperands(line, NAMES)).toEqual(['$t0', '$s7'])
  })

  it('returns [] for lines without register operands', () => {
    expect(parseRegisterOperands('[0x00400050] 0x0000000c  syscall', NAMES)).toEqual([])
  })

  it('dedupes repeated operands', () => {
    const line = '[0x00400030] 0x012a4020  add $8, $8, $8 ; 9: add $t0, $t0, $t0'
    expect(parseRegisterOperands(line, NAMES)).toEqual(['$t0'])
  })
})
