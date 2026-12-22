import { describe, expect, it } from 'vitest'
import { effectBytes, effectsFromEvents } from '~/language-support/effects'

describe('complete step effects', () => {
  it('preserves all targets of a batch larger than event history capacity', () => {
    const events = Array.from({ length: 400 }, (_, i) => ({
      seq: i,
      at: null,
      kind: 'write' as const,
      target: { kind: 'byte' as const, address: i, length: 1 },
    }))
    const effects = effectsFromEvents(events)
    expect(effectBytes(effects.writes).size).toBe(400)
    expect(effects.changes).toEqual([])
  })
  it('keeps register changes distinct from observed writes', () => {
    const effects = effectsFromEvents([{ seq: 0, at: null, kind: 'write', target: { kind: 'register', name: '$t0' } }], true)
    expect(effects.writes).toEqual([])
    expect(effects.changes).toEqual([{ kind: 'register', name: '$t0' }])
  })
  it('preserves addressless field identity and path', () => {
    const loc = { key: '#1', address: null }
    const effects = effectsFromEvents([{ seq: 0, at: null, kind: 'write', target: { kind: 'field', loc, path: ['next'] } }])
    expect(effects.writes).toEqual([{ kind: 'value', loc, path: ['next'] }])
    expect(effectBytes(effects.writes).size).toBe(0)
  })
})
