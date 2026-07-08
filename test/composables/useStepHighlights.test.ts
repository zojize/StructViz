import type { AdapterEvent } from '~/composables/adapters/types'
import { describe, expect, it } from 'vitest'
import { lastStepWrittenBytes } from '~/composables/useStepHighlights'

function step(seq: number): AdapterEvent {
  return { seq, at: null, kind: 'step' }
}
function write(seq: number, address: number, length: number): AdapterEvent {
  return { seq, at: null, kind: 'write', target: { kind: 'byte', address, length } }
}

describe('lastStepWrittenBytes', () => {
  it('collects byte writes between the last two step events', () => {
    const events = [step(0), write(1, 100, 2), step(2)]
    expect([...lastStepWrittenBytes(events)].sort((a, b) => a - b)).toEqual([100, 101])
  })
  it('ignores writes from earlier steps', () => {
    const events = [write(0, 50, 1), step(1), write(2, 100, 1), step(3)]
    expect([...lastStepWrittenBytes(events)]).toEqual([100])
  })
  it('returns empty when no step event exists', () => {
    expect(lastStepWrittenBytes([write(0, 100, 1)]).size).toBe(0)
  })
})
