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
