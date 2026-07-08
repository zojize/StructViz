import { describe, expect, it } from 'vitest'
import { computeBytesPerRow } from '~/components/MemoryMap/layoutMath'

describe('computeBytesPerRow', () => {
  it('snaps down to a multiple of the word size', () => {
    // 72 label + 16 padding + 9*32 = 376 → raw 9 → snapped 8
    expect(computeBytesPerRow(376, 72, 32)).toBe(8)
  })
  it('never returns below one word', () => {
    expect(computeBytesPerRow(0, 72, 32)).toBe(4)
    expect(computeBytesPerRow(72 + 16 + 5 * 32, 72, 32)).toBe(4)
  })
  it('keeps exact multiples', () => {
    expect(computeBytesPerRow(72 + 16 + 8 * 32, 72, 32)).toBe(8)
  })
})
