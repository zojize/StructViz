// src/composables/adapters/jsspim-helpers.ts
/**
 * Pure helpers for the JsSpim adapter, extracted for unit testing — the
 * adapter itself only runs against the Emscripten module in a real browser.
 */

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

/**
 * Register operands of a SPIM disassembly line, in appearance order,
 * deduped. Looks only at the decoded instruction (between the two hex
 * columns and the `;` comment). SPIM prints numeric names (`$8`) — mapped
 * through `names` (hardware order 0-31); symbolic names pass through
 * lowercased.
 */
export function parseRegisterOperands(disasmLine: string, names: readonly string[]): string[] {
  const decoded = disasmLine
    .replace(/^\[0x[0-9a-f]+\]\s*0x[0-9a-f]+\s*/i, '')
    .split(';')[0]
  const out: string[] = []
  for (const m of decoded.matchAll(/\$(\d+|[a-z]+\d?)/gi)) {
    const tok = m[1]
    const name = /^\d+$/.test(tok) ? names[Number(tok)] : `$${tok.toLowerCase()}`
    if (name && !out.includes(name))
      out.push(name)
  }
  return out
}

interface ByteRun { address: number, length: number }

/**
 * Byte-granular diff between two little-endian int32 windows that may
 * start at different base addresses (SPIM's stack window grows downward
 * as $sp moves). Bytes with no counterpart in `prev` compare against 0.
 * Returns contiguous runs of differing bytes, ascending by address.
 */
export function diffWindowBytes(
  prev: Int32Array,
  prevBase: number,
  next: Int32Array,
  nextBase: number,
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
    if (prevWord === nextWord)
      continue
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
