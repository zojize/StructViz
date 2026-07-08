import type { AdapterEvent } from '~/composables/adapters/types'
import { computed } from 'vue'
import { useActiveAdapter } from '~/composables/adapters/registry'

/**
 * Reactive read/write highlights derived from the most recent step's events
 * in the active adapter's `recentEvents` log. Currently only covers
 * registers (the only target the MIPS adapter emits today); byte / field
 * targets can be added when adapters start emitting them.
 *
 * Boundary detection: events for step N sit between step N-1's `step` event
 * and step N's `step` event. We walk backwards from the tail of the log,
 * past any trailing halt/error/stdout events, find the most recent `step`,
 * then collect register `ref`/`write` events backwards until the previous
 * `step` event (or log start). Halt/error/stdout don't carry register
 * highlights.
 */
export function useStepHighlights() {
  const adapter = useActiveAdapter()

  const lastStepRegisters = computed(() => {
    const reads = new Set<string>()
    const writes = new Set<string>()
    const events = adapter.value.recentEvents.value

    let i = events.length - 1
    while (i >= 0 && events[i].kind !== 'step') i--
    if (i < 0)
      return { reads, writes }

    for (let j = i - 1; j >= 0; j--) {
      const e = events[j]
      if (e.kind === 'step')
        break
      if (e.kind === 'ref' && e.from.kind === 'register')
        reads.add(e.from.name)
      else if (e.kind === 'write' && e.target.kind === 'register')
        writes.add(e.target.name)
    }
    return { reads, writes }
  })

  return { lastStepRegisters }
}

/**
 * Byte addresses written during the most recent completed step. Pure —
 * index.vue calls this directly on the active adapter's event log (it
 * can't inject the registry it provides itself); useStepHighlights-style
 * consumers may wrap it in a computed.
 */
export function lastStepWrittenBytes(events: readonly AdapterEvent[]): Set<number> {
  const bytes = new Set<number>()
  let i = events.length - 1
  while (i >= 0 && events[i].kind !== 'step') i--
  for (let j = i - 1; j >= 0; j--) {
    const e = events[j]
    if (e.kind === 'step')
      break
    if (e.kind === 'write' && e.target.kind === 'byte') {
      for (let a = e.target.address; a < e.target.address + e.target.length; a++)
        bytes.add(a)
    }
  }
  return bytes
}
