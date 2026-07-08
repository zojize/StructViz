/**
 * Bytes per row for a byte column: how many fixed-width cells fit beside
 * the address label, snapped DOWN to a whole word so rows start
 * word-aligned and no word straddles a row break. Floor: one word.
 */
export function computeBytesPerRow(
  committedWidth: number,
  labelWidth: number,
  cellWidth: number,
  wordSize = 4,
): number {
  const available = Math.max(0, committedWidth - labelWidth - 16)
  const raw = Math.floor(available / cellWidth)
  return Math.max(wordSize, raw - (raw % wordSize))
}
