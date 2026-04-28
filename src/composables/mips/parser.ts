import type { MipsRegister } from './registers'
// src/composables/mips/parser.ts
import type { MipsInstruction, ParsedProgram } from './types'
import { isMipsRegister } from './registers'
import { MipsParseError } from './types'

const COMMENT_RE = /#.*$/

function expectRegister(tok: string, line: number): MipsRegister {
  if (!isMipsRegister(tok))
    throw new MipsParseError(`Unknown register: ${tok}`, line)
  return tok
}

function parseImm(tok: string, line: number): number {
  // Decimal or 0x-prefixed hex; accept negative
  const n = tok.startsWith('-')
    ? -Number(tok.slice(1).startsWith('0x') ? tok.slice(1) : tok.slice(1))
    : Number(tok.startsWith('0x') ? tok : tok)
  if (!Number.isFinite(n))
    throw new MipsParseError(`Invalid immediate: ${tok}`, line)
  return n
}

function tokenizeOperands(rest: string): string[] {
  return rest.split(',').map(s => s.trim()).filter(s => s.length > 0)
}

type RawTarget = { kind: 'label', name: string } | { kind: 'index', index: number }

type RawInstr
  = | MipsInstruction
    | { op: 'beq' | 'bne', rs: MipsRegister, rt: MipsRegister, _target: RawTarget, line: number }
    | { op: 'j' | 'jal', _target: RawTarget, line: number }

export function parseMips(source: string): ParsedProgram {
  const lines = source.split('\n')
  const raw: RawInstr[] = []
  const labels: Record<string, number> = {}
  const sourceLines: number[] = []

  for (let i = 0; i < lines.length; i++) {
    const lineNum = i + 1
    let line = lines[i].replace(COMMENT_RE, '').trim()
    if (line === '')
      continue

    // Skip assembler directives (.text, .data, .globl, .word ...). Our
    // subset doesn't model segments or symbols, so directives are no-ops.
    // Including them lets templates stay compatible with full SPIM, which
    // requires `.globl main` / `main:` for its startup trap handler.
    if (line.startsWith('.'))
      continue

    // Strip optional leading label
    const labelMatch = line.match(/^([a-z_]\w*):(.*)/i)
    if (labelMatch) {
      labels[labelMatch[1]] = raw.length
      line = labelMatch[2].trim()
      if (line === '')
        continue
    }

    const spaceAt = line.search(/\s/)
    const op = (spaceAt === -1 ? line : line.slice(0, spaceAt)).toLowerCase()
    const rest = spaceAt === -1 ? '' : line.slice(spaceAt + 1)
    const operands = tokenizeOperands(rest)

    let instr: RawInstr
    switch (op) {
      case 'add':
      case 'sub':
      case 'and':
      case 'or':
      case 'xor':
      case 'slt': {
        if (operands.length !== 3)
          throw new MipsParseError(`${op} expects 3 operands`, lineNum)
        instr = {
          op,
          rd: expectRegister(operands[0], lineNum),
          rs: expectRegister(operands[1], lineNum),
          rt: expectRegister(operands[2], lineNum),
          line: lineNum,
        }
        break
      }
      case 'addi':
      case 'slti': {
        if (operands.length !== 3)
          throw new MipsParseError(`${op} expects 3 operands`, lineNum)
        instr = {
          op,
          rt: expectRegister(operands[0], lineNum),
          rs: expectRegister(operands[1], lineNum),
          imm: parseImm(operands[2], lineNum),
          line: lineNum,
        }
        break
      }
      case 'beq':
      case 'bne': {
        if (operands.length !== 3)
          throw new MipsParseError(`${op} expects 3 operands`, lineNum)
        instr = {
          op,
          rs: expectRegister(operands[0], lineNum),
          rt: expectRegister(operands[1], lineNum),
          _target: { kind: 'label', name: operands[2] },
          line: lineNum,
        }
        break
      }
      case 'j':
      case 'jal': {
        if (operands.length !== 1)
          throw new MipsParseError(`${op} expects 1 operand`, lineNum)
        instr = {
          op,
          _target: { kind: 'label', name: operands[0] },
          line: lineNum,
        }
        break
      }
      case 'jr': {
        if (operands.length !== 1)
          throw new MipsParseError('jr expects 1 operand', lineNum)
        instr = { op: 'jr', rs: expectRegister(operands[0], lineNum), line: lineNum }
        break
      }
      case 'lw':
      case 'sw': {
        if (operands.length !== 2)
          throw new MipsParseError(`${op} expects 2 operands`, lineNum)
        const m = operands[1].match(/^(-?\d+)\(([^)]+)\)$/)
        if (!m)
          throw new MipsParseError(`${op} expects offset(base) form`, lineNum)
        instr = {
          op,
          rt: expectRegister(operands[0], lineNum),
          base: expectRegister(m[2], lineNum),
          offset: Number.parseInt(m[1], 10),
          line: lineNum,
        }
        break
      }
      case 'syscall': {
        if (operands.length !== 0)
          throw new MipsParseError('syscall takes no operands', lineNum)
        instr = { op: 'syscall', line: lineNum }
        break
      }
      case 'li': {
        if (operands.length !== 2)
          throw new MipsParseError('li expects 2 operands', lineNum)
        instr = {
          op: 'addi',
          rt: expectRegister(operands[0], lineNum),
          rs: '$zero',
          imm: parseImm(operands[1], lineNum),
          line: lineNum,
        }
        break
      }
      case 'move': {
        if (operands.length !== 2)
          throw new MipsParseError('move expects 2 operands', lineNum)
        instr = {
          op: 'add',
          rd: expectRegister(operands[0], lineNum),
          rs: '$zero',
          rt: expectRegister(operands[1], lineNum),
          line: lineNum,
        }
        break
      }
      default:
        throw new MipsParseError(`Unknown opcode: ${op}`, lineNum)
    }

    raw.push(instr)
    sourceLines.push(lineNum)
  }

  // Pass 2: resolve label-name targets to instruction indices
  const instructions: MipsInstruction[] = raw.map((r) => {
    if ('_target' in r) {
      const t = r._target
      let target: number
      if (t.kind === 'index') {
        target = t.index
      }
      else if (labels[t.name] === undefined) {
        throw new MipsParseError(`Undefined label: ${t.name}`, r.line)
      }
      else {
        target = labels[t.name]
      }
      if (r.op === 'beq' || r.op === 'bne')
        return { op: r.op, rs: r.rs, rt: r.rt, target, line: r.line }
      return { op: r.op, target, line: r.line }
    }
    return r
  })

  return { instructions, labels, sourceLines }
}
