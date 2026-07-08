// test/adapters/jsspim-helpers.test.ts
import { describe, expect, it } from 'vitest'
import { filterSpimOutput } from '~/composables/adapters/jsspim-helpers'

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
