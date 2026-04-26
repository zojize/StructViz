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

export function parseMips(source: string): ParsedProgram {
  const lines = source.split('\n')
  const instructions: MipsInstruction[] = []
  const labels: Record<string, number> = {}
  const sourceLines: number[] = []

  for (let i = 0; i < lines.length; i++) {
    const lineNum = i + 1
    let line = lines[i].replace(COMMENT_RE, '').trim()
    if (line === '')
      continue

    // Strip optional leading label
    const labelMatch = line.match(/^([a-z_]\w*):(.*)/i)
    if (labelMatch) {
      labels[labelMatch[1]] = instructions.length
      line = labelMatch[2].trim()
      if (line === '')
        continue
    }

    const spaceAt = line.search(/\s/)
    const op = (spaceAt === -1 ? line : line.slice(0, spaceAt)).toLowerCase()
    const rest = spaceAt === -1 ? '' : line.slice(spaceAt + 1)
    const operands = tokenizeOperands(rest)

    let instr: MipsInstruction
    switch (op) {
      case 'add':
      case 'sub': {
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
      case 'addi': {
        if (operands.length !== 3)
          throw new MipsParseError('addi expects 3 operands', lineNum)
        instr = {
          op: 'addi',
          rt: expectRegister(operands[0], lineNum),
          rs: expectRegister(operands[1], lineNum),
          imm: parseImm(operands[2], lineNum),
          line: lineNum,
        }
        break
      }
      default:
        throw new MipsParseError(`Unknown opcode: ${op}`, lineNum)
    }

    instructions.push(instr)
    sourceLines.push(lineNum)
  }

  return { instructions, labels, sourceLines }
}
