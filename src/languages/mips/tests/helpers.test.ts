import { describe, expect, it } from 'vitest'
import { diffRegisterWrites, diffWindowBytes, filterSpimOutput, parseRegisterReads, parseSpimDiagnostic } from '~/languages/mips/helpers'

describe('parseSpimDiagnostic', () => {
  it('extracts the first parser error and the reported input line', () => {
    expect(parseSpimDiagnostic([
      'Based on <a href="spim">SPIM</a>',
      'spim: (parser) syntax error on line 12 of file input.s',
      '\t    badop $t0',
      '\t    ^',
      'spim: (parser) Unknown character on line 15 of file input.s',
    ])).toEqual({ kind: 'parse', message: 'syntax error', at: { line: 12 } })
  })

  it('keeps warnings, banners and handled exceptions out of the error state', () => {
    expect(parseSpimDiagnostic([
      'spim: (parser) Warning: repeat directive ignored on line 2 of file input.s',
      'spim: (parser) immediate value (90000) out of range (-32768 .. 32767) on line 5 of file input.s',
      'Warning: local symbol missing was not defined',
      'Breakpoint encountered at 0x00400024',
      'Exception occurred at PC=0x00400024',
      '  Bad address in data/stack read: 0x00000064',
      '  Exception 7  [Bad data address]  occurred and ignored',
      'Execution finished',
    ])).toBeNull()
  })

  it.each([
    'Attempt to execute non-instruction at 0x00400030',
    'Instruction references undefined symbol at 0x00400024',
    'Memory address out of bounds',
    'Exception 6  [Bad instruction address]',
  ])('recognizes %s without inventing a source line', (message) => {
    expect(parseSpimDiagnostic([`  ${message} `, 'Execution finished'])).toEqual({ kind: 'runtime', message, at: null })
  })
})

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

  it('passes repeated user output containing "ignored" mid-sentence through every time', () => {
    const seen = new Set<string>()
    expect(filterSpimOutput('request ignored', seen)).toEqual(['request ignored'])
    expect(filterSpimOutput('request ignored', seen)).toEqual(['request ignored'])
  })

  it('dedupes the "Exception N [...] occurred and ignored" noise shape', () => {
    const seen = new Set<string>()
    const noise = 'Exception 7  [Bad data address]  occurred and ignored'
    expect(filterSpimOutput(noise, seen)).toEqual([noise])
    expect(filterSpimOutput(noise, seen)).toEqual([])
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

describe('parseRegisterReads', () => {
  it('maps numeric register names through the name table', () => {
    const line = '[0x00400024] 0x01098020  add $16, $8, $9   ; 12: add $s0, $t0, $t1'
    expect(parseRegisterReads(line, NAMES)).toEqual(['$t0', '$t1'])
  })

  it('ignores registers in the source comment after ";"', () => {
    const line = '[0x00400020] 0x24080001  addiu $8, $0, 1  ; 5: li $t0, 1'
    expect(parseRegisterReads(line, NAMES)).toEqual(['$zero'])
  })

  it('handles memory-operand syntax', () => {
    const line = '[0x00400040] 0xaee80000  sw $8, 0($23)    ; 40: sw $t0, 0($s7)'
    expect(parseRegisterReads(line, NAMES)).toEqual(['$t0', '$s7'])
  })

  it('treats $s8, $fp and $30 as the same input register', () => {
    expect(parseRegisterReads('lw $t0, 4($s8)', NAMES)).toEqual(['$fp'])
    expect(parseRegisterReads('sw $S8, 0($fp)', NAMES)).toEqual(['$fp'])
    expect(parseRegisterReads('addu $s8, $30, $s8', NAMES)).toEqual(['$fp'])
    expect(parseRegisterReads('addiu $s8, $sp, 0', NAMES)).toEqual(['$sp'])
  })

  it('separates source operands from destinations before removing duplicates', () => {
    expect(parseRegisterReads('addiu $8, $8, 1', NAMES)).toEqual(['$t0'])
    expect(parseRegisterReads('addiu $8, $9, 0', NAMES)).toEqual(['$t1'])
    expect(parseRegisterReads('lw $t0, 0($sp)', NAMES)).toEqual(['$sp'])
    expect(parseRegisterReads('beq $t0, $zero, 4', NAMES)).toEqual(['$t0', '$zero'])
    expect(parseRegisterReads('jalr $ra, $t0', NAMES)).toEqual(['$t0'])
    expect(parseRegisterReads('lui $8, 123', NAMES)).toEqual([])
    expect(parseRegisterReads('unknown $8, $9', NAMES)).toEqual([])
  })

  it('returns [] for lines without register operands', () => {
    expect(parseRegisterReads('[0x00400050] 0x0000000c  syscall', NAMES)).toEqual([])
  })

  it('dedupes repeated operands', () => {
    const line = '[0x00400030] 0x012a4020  add $8, $8, $8 ; 9: add $t0, $t0, $t0'
    expect(parseRegisterReads(line, NAMES)).toEqual(['$t0'])
  })
})

describe('diffWindowBytes', () => {
  const BASE = 0x10010000
  it('reports the changed byte of a stored word', () => {
    const prev = new Int32Array([0, 0])
    const next = new Int32Array([0, 0x0000000A])
    expect(diffWindowBytes(prev, BASE, next, BASE)).toEqual([{ address: BASE + 4, length: 1 }])
  })
  it('reports only the changed bytes within a word', () => {
    const prev = new Int32Array([0x00FF0000])
    const next = new Int32Array([0x00AA0000])
    expect(diffWindowBytes(prev, BASE, next, BASE)).toEqual([{ address: BASE + 2, length: 1 }])
  })
  it('coalesces adjacent changed bytes across word boundaries', () => {
    const prev = new Int32Array([0, 0])
    const next = new Int32Array([0xFF000000 | 0, 0x000000FF])
    expect(diffWindowBytes(prev, BASE, next, BASE)).toEqual([{ address: BASE + 3, length: 2 }])
  })
  it('splits non-adjacent changes into separate runs', () => {
    const prev = new Int32Array([0, 0, 0])
    const next = new Int32Array([0x000000FF, 0, 0x000000FF])
    expect(diffWindowBytes(prev, BASE, next, BASE)).toEqual([
      { address: BASE, length: 1 },
      { address: BASE + 8, length: 1 },
    ])
  })
  it('treats words newly visible in a grown stack window as diffed against 0', () => {
    // stack windows end at the same top; next is one word deeper
    const top = 0x80000000
    const prev = new Int32Array([0x11111111])
    const next = new Int32Array([0x000000AA, 0x11111111])
    const runs = diffWindowBytes(prev, top - 4, next, top - 8)
    expect(runs).toEqual([{ address: top - 8, length: 1 }])
  })
})
