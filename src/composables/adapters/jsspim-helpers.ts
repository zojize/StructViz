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
export const SPIM_NOISE_RE = /exception occurred|bad address|unaligned address|address out of range|ignored/i

/**
 * Filter one print/printErr payload into displayable lines.
 * - Drops HTML link noise and "Execution finished" banners.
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
