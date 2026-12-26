import type { AdapterState } from '~/language-support/contract/adapter'
import { describe, expect, it } from 'vitest'
import { shallowRef } from 'vue'
import { createMipsSource } from '../source'

function machineState(overrides: Partial<AdapterState>): AdapterState {
  return { halted: false, pc: 0x400000, currentLocation: null, stdout: '', error: null, ...overrides }
}

describe('mIPS source lens', () => {
  it('highlights the non-whitespace part of the reported line in the current source', () => {
    const code = shallowRef('.text\r\n\t  badop $t0  \r\n  syscall')
    const source = createMipsSource({ state: machineState({}) }, code)
    expect(source.errorRange({ line: 2 })).toEqual({ startLine: 2, endLine: 2, startColumn: 4, endColumn: 13 })
    code.value = 'main:\n  syscall'
    expect(source.errorRange({ line: 2 })).toEqual({ startLine: 2, endLine: 2, startColumn: 3, endColumn: 10 })
  })

  it('clamps line numbers to the file and skips missing or blank source', () => {
    const code = shallowRef('nop\n  \t\n  jr $ra  ')
    const source = createMipsSource({ state: machineState({}) }, code)
    expect(source.errorRange({ line: -1 })).toEqual({ startLine: 1, endLine: 1, startColumn: 1, endColumn: 4 })
    expect(source.errorRange({ line: 99 })).toEqual({ startLine: 3, endLine: 3, startColumn: 3, endColumn: 9 })
    expect(source.errorRange({ line: 2 })).toBeNull()
    expect(source.errorRange(null)).toBeNull()
    code.value = ''
    expect(source.errorRange({ line: 1 })).toBeNull()
  })

  it('preserves the final user instruction highlight after halt', () => {
    const source = createMipsSource({ state: machineState({ halted: true, currentLocation: { line: 2 } }) }, shallowRef('li $v0, 10\nsyscall'))
    expect(source.current()).toEqual({
      availability: 'user',
      highlightWhenHalted: true,
      range: { startLine: 2, endLine: 2, startColumn: 1, endColumn: 1, wholeLine: true },
    })
  })

  it('classifies foreign instructions and supplies their context labels', () => {
    const state = machineState({ currentLocation: { line: 99 } })
    const source = createMipsSource({ state }, shallowRef('syscall'))
    expect(source.current()).toEqual({ availability: 'foreign', range: null, label: 'startup trap handler' })
    state.pc = 0x80000080
    expect(source.current()).toEqual({ availability: 'foreign', range: null, label: 'kernel exception handler' })
    state.pc = null
    state.currentLocation = null
    expect(source.current()).toEqual({ availability: 'none', range: null })
  })
})
