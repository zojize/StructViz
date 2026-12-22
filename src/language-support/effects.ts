import type { AdapterEvent } from './contract/adapter'
import type { EffectTarget, StepEffects } from './contract/effects'

export function emptyEffects(): StepEffects {
  return { reads: [], writes: [], changes: [] }
}

/**
 * Translate a full producer batch before history eviction. Some machines only
 * report differences; their legacy write events are changes.
 */
export function effectsFromEvents(events: readonly AdapterEvent[], inferredWrites = false): StepEffects {
  const reads: EffectTarget[] = []
  const writes: EffectTarget[] = []
  const changes: EffectTarget[] = []
  for (const event of events) {
    if (event.kind !== 'ref' && event.kind !== 'write')
      continue
    const target = event.kind === 'ref' ? event.from : event.target
    const value: EffectTarget = target.kind === 'field'
      ? { kind: 'value', loc: target.loc, path: target.path }
      : target.kind === 'byte'
        ? { kind: 'byte', address: target.address, length: 'length' in target && typeof target.length === 'number' ? target.length : 1 }
        : target
    if (event.kind === 'ref')
      reads.push(value)
    else if (inferredWrites)
      changes.push(value)
    else
      writes.push(value)
  }
  return { reads, writes, changes }
}

/** Expand byte spans only; object identities never become numeric addresses. */
export function effectBytes(targets: readonly EffectTarget[]): Set<number> {
  const bytes = new Set<number>()
  for (const target of targets) {
    if (target.kind === 'byte') {
      for (let address = target.address; address < target.address + target.length; address++)
        bytes.add(address)
    }
  }
  return bytes
}
