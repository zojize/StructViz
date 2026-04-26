import { describe, expect, it } from 'vitest'
import { isMipsRegister, MIPS_REGISTERS } from '../../src/composables/mips/registers'

describe('mips registers', () => {
  it('has 32 registers', () => {
    expect(MIPS_REGISTERS.length).toBe(32)
  })

  it('isMipsRegister recognizes standard names', () => {
    expect(isMipsRegister('$zero')).toBe(true)
    expect(isMipsRegister('$t0')).toBe(true)
    expect(isMipsRegister('$ra')).toBe(true)
  })

  it('isMipsRegister rejects unknown names', () => {
    expect(isMipsRegister('$bogus')).toBe(false)
    expect(isMipsRegister('t0')).toBe(false) // missing $
  })
})
