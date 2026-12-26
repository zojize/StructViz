/**
 * Pure helpers for the JsSpim adapter, extracted for unit testing — the
 * adapter itself only runs against the Emscripten module in a real browser.
 */
import type { AdapterError } from '~/language-support/contract/adapter'

// SPIM's yywarn uses the same prefix as yyerror, even for range warnings.
const PARSER_WARNING_RE = /^(?:warning:|immediate value .* out of range|shift distance can only be|(?:rfe|eret) should only be used)/i
const RUNTIME_FAULT_RE = /^(?:attempt to execute non-instruction|instruction references undefined symbol|memory address out of bounds)\b/i

/** First actionable diagnostic from one assembly or instruction. */
export function parseSpimDiagnostic(stderrLines: readonly string[]): AdapterError | null {
  for (const raw of stderrLines) {
    const message = raw.trim()
    const parser = message.match(/^spim:\s*\(parser\)\s+(\S.*) on line (\d+) of file input\.s$/i)
    if (parser && !PARSER_WARNING_RE.test(parser[1])) {
      const line = Number(parser[2])
      return { kind: 'parse', message: parser[1], at: line ? { line } : null }
    }
    if (RUNTIME_FAULT_RE.test(message) || (/^exception \d+\s*\[.+\]/i.test(message) && !/occurred and ignored/i.test(message)))
      return { kind: 'runtime', message, at: null }
  }
  return null
}

/**
 * SPIM exception/diagnostic lines that flood the terminal when a faulting
 * instruction re-executes in a loop (SPIM splits them across stdout and
 * stderr and repeats them per instruction). Only lines matching this are
 * deduplicated; ordinary program output must never be swallowed.
 */
export const SPIM_NOISE_RE = /^\s*(?:exception occurred at pc=0x|bad address in (?:data|stack|text)|unaligned address|memory address out of (?:bounds|range)|exception \d+\s*\[)/i

/**
 * Filter one print/printErr payload into displayable lines.
 * - Drops HTML link noise, "Execution finished" banners, and blank lines.
 * - Dedupes noise lines (matching SPIM_NOISE_RE) via `seenNoise`, mutated
 *   in place — the caller owns the set's lifetime (cleared on init/reset).
 * - Everything else passes through, preserving original indentation.
 */
export function filterSpimOutput(text: string, seenNoise: Set<string>): string[] {
  const out: string[] = []
  for (const line of text.split('\n')) {
    if (/<a\s+href/i.test(line))
      continue
    if (/^\s*Execution finished\s*$/i.test(line))
      continue
    const trimmed = line.trim()
    if (!trimmed)
      continue
    if (SPIM_NOISE_RE.test(trimmed)) {
      if (seenNoise.has(trimmed))
        continue
      seenNoise.add(trimmed)
    }
    out.push(line)
  }
  return out
}

/**
 * Register write-set between two register-file snapshots. Index-aligned
 * with `names`; index 0 ($zero) is hardwired and never reported.
 */
export function diffRegisterWrites(
  prev: ArrayLike<number>,
  next: ArrayLike<number>,
  names: readonly string[],
): string[] {
  const writes: string[] = []
  for (let i = 1; i < names.length; i++) {
    if (prev[i] !== next[i])
      writes.push(names[i])
  }
  return writes
}

// JsSpim prints decoded instructions, even for assembler pseudo-ops. Classify
// positions before deduplicating, since a destination can also be an input.
const destinationFirst = new Set(`add addi addiu addu and andi clo clz ext jalr
  lb lbu lh lhu ll lui lw lwu mfhi mflo movn movz mul nor or ori rotr rotrv
  seb seh sll sllv slt slti sltiu sltu sra srav srl srlv sub subu wsbh xor xori`.split(/\s+/))
const inputsOnly = new Set(`beq beql bgez bgezal bgezall bgezl bgtz bgtzl
  blez blezl bltz bltzal bltzall bltzl bne bnel div divu ins jr lwl lwr madd
  maddu msub msubu mthi mtlo mult multu sb sc sh sw swl swr teq teqi tge tgei
  tgeiu tgeu tlt tlti tltiu tltu tne tnei`.split(/\s+/))

/** Explicit general-register inputs only. Omit unknown and implicit operands. */
export function parseRegisterReads(line: string, names: readonly string[]): string[] {
  const decoded = line.replace(/^\s*\[0x[0-9a-f]+\]\s*0x[0-9a-f]+\s*/i, '').split(';')[0].trim()
  const opcode = decoded.split(/\s/, 1)[0].toLowerCase()
  const operands = decoded.slice(opcode.length).split(',')
  if (destinationFirst.has(opcode) && !(opcode === 'jalr' && operands.length === 1))
    operands.shift()
  else if (opcode === 'mtc0' || opcode === 'mtc1')
    operands.length = 1
  else if (opcode !== 'jalr' && !inputsOnly.has(opcode))
    return []
  const out: string[] = []
  for (const m of operands.join(',').matchAll(/\$(\d+|[a-z]+\d*)/gi)) {
    const tok = m[1].toLowerCase()
    const name = /^\d+$/.test(tok) ? names[Number(tok)] : tok === 's8' ? '$fp' : `$${tok}`
    if (name && names.includes(name) && !out.includes(name))
      out.push(name)
  }
  return out
}

interface ByteRun { address: number, length: number }

/**
 * Byte-granular diff between two little-endian int32 windows that may
 * start at different base addresses (SPIM's stack window grows downward
 * as $sp moves). Bytes with no counterpart in `prev` compare against 0.
 * Returns contiguous runs of differing bytes, ascending by address. Capture
 * the changed words in the same pass for instruction history.
 */
export function diffWindowBytes(
  prev: Int32Array,
  prevBase: number,
  next: Int32Array,
  nextBase: number,
  onWordChange?: (address: number, before: number, after: number) => void,
): ByteRun[] {
  const runs: ByteRun[] = []
  let runStart = -1
  let runEnd = -1
  const flush = () => {
    if (runStart >= 0)
      runs.push({ address: runStart, length: runEnd - runStart })
    runStart = runEnd = -1
  }
  for (let i = 0; i < next.length; i++) {
    const wordAddr = nextBase + i * 4
    const pIdx = (wordAddr - prevBase) >> 2
    const prevWord = pIdx >= 0 && pIdx < prev.length ? prev[pIdx] : 0
    const nextWord = next[i]
    if ((prevWord >>> 0) === (nextWord >>> 0))
      continue
    onWordChange?.(wordAddr, prevWord, nextWord)
    for (let b = 0; b < 4; b++) {
      if (((prevWord >>> (b * 8) ^ nextWord >>> (b * 8)) & 0xFF) === 0)
        continue
      const addr = wordAddr + b
      if (runStart >= 0 && addr !== runEnd)
        flush()
      if (runStart < 0)
        runStart = addr
      runEnd = addr + 1
    }
  }
  flush()
  return runs
}
