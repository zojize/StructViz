import { computed } from 'vue'
import { useActiveAdapter } from '~/language-support/injection'

/** Register highlights use the complete latest operation, including partial failures. */
export function useStepHighlights() {
  const adapter = useActiveAdapter()

  const lastStepRegisters = computed(() => {
    const reads = new Set<string>()
    const writes = new Set<string>()
    const effects = adapter.value.lastStep.value
    for (const target of effects.reads) {
      if (target.kind === 'register')
        reads.add(target.name)
    }
    for (const target of [...effects.writes, ...effects.changes]) {
      if (target.kind === 'register')
        writes.add(target.name)
    }
    return { reads, writes }
  })

  return { lastStepRegisters }
}
