import { describe, expect, it } from 'vitest'
import { parseMips } from '../../src/composables/mips/parser'

describe('mips parser', () => {
  it('parses a single add instruction', () => {
    const p = parseMips('add $t0, $t1, $t2')
    expect(p.instructions).toEqual([
      { op: 'add', rd: '$t0', rs: '$t1', rt: '$t2', line: 1 },
    ])
    expect(p.labels).toEqual({})
  })

  it('parses addi with positive and negative immediates', () => {
    const p = parseMips('addi $t0, $t1, 5\naddi $t2, $t3, -7')
    expect(p.instructions).toEqual([
      { op: 'addi', rt: '$t0', rs: '$t1', imm: 5, line: 1 },
      { op: 'addi', rt: '$t2', rs: '$t3', imm: -7, line: 2 },
    ])
  })

  it('strips comments and blank lines', () => {
    const src = `
      # leading comment
      add $t0, $t1, $t2  # trailing comment

      sub $t3, $t4, $t5
    `
    const p = parseMips(src)
    expect(p.instructions).toHaveLength(2)
    expect(p.instructions[0].op).toBe('add')
    expect(p.instructions[1].op).toBe('sub')
  })

  it('throws on unknown register', () => {
    expect(() => parseMips('add $bogus, $t1, $t2')).toThrow(/unknown register/i)
  })

  it('throws on unknown opcode', () => {
    expect(() => parseMips('frob $t0, $t1, $t2')).toThrow(/unknown (op|instruction)/i)
  })
})

describe('mips parser — branches and jumps', () => {
  it('parses beq with a forward label reference', () => {
    const src = `
      beq $t0, $t1, end
      add $t0, $t0, $t0
      end:
      sub $t0, $t0, $t0
    `
    const p = parseMips(src)
    expect(p.instructions[0]).toMatchObject({ op: 'beq', rs: '$t0', rt: '$t1', target: 2 })
    expect(p.labels.end).toBe(2)
  })

  it('parses j and jr', () => {
    const p = parseMips('start: j start\njr $ra')
    expect(p.instructions[0]).toMatchObject({ op: 'j', target: 0 })
    expect(p.instructions[1]).toMatchObject({ op: 'jr', rs: '$ra' })
  })

  it('parses lw and sw with offset(base) syntax', () => {
    const p = parseMips('lw $t0, 4($sp)\nsw $t1, -8($fp)')
    expect(p.instructions[0]).toMatchObject({ op: 'lw', rt: '$t0', base: '$sp', offset: 4 })
    expect(p.instructions[1]).toMatchObject({ op: 'sw', rt: '$t1', base: '$fp', offset: -8 })
  })

  it('parses syscall', () => {
    const p = parseMips('syscall')
    expect(p.instructions).toEqual([{ op: 'syscall', line: 1 }])
  })

  it('throws on undefined label', () => {
    expect(() => parseMips('beq $t0, $t1, nowhere')).toThrow(/undefined label.*nowhere/i)
  })
})

describe('mips parser — pseudo-instructions', () => {
  it('lowers `li $t0, 42` to addi $t0, $zero, 42', () => {
    const p = parseMips('li $t0, 42')
    expect(p.instructions).toEqual([
      { op: 'addi', rt: '$t0', rs: '$zero', imm: 42, line: 1 },
    ])
  })

  it('lowers `move $t0, $t1` to add $t0, $zero, $t1', () => {
    const p = parseMips('move $t0, $t1')
    expect(p.instructions).toEqual([
      { op: 'add', rd: '$t0', rs: '$zero', rt: '$t1', line: 1 },
    ])
  })
})
