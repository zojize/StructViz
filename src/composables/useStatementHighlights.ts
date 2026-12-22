import type { Loc, ValueNode } from '~/language-support/contract/values'
import { computed } from 'vue'
import { useActiveAdapter } from '~/language-support/injection'
import { effectMatches } from '~/visualization/effects'

/** Paused-statement highlights work for byte storage and object identities. */
export function useStatementHighlights() {
  const adapter = useActiveAdapter()
  const statement = computed(() => {
    const current = adapter.value
    return current.state.error ? current.lastStep.value : current.source?.statement() ?? current.lastStep.value
  })
  const isRead = (loc: Loc) => effectMatches(statement.value.reads, loc, adapter.value.values)
  const isWrite = (loc: Loc) => effectMatches(statement.value.writes, loc, adapter.value.values)
  function accessAttributes(node: ValueNode) {
    const read = isRead(node.loc)
    const write = isWrite(node.loc)
    if (!read && !write)
      return {}
    return {
      'data-store-access': read && write ? 'read write' : read ? 'read' : 'write',
      'aria-description': read && write ? 'Read and written' : read ? 'Read' : 'Written',
    }
  }
  return {
    statement,
    isRead,
    isWrite,
    accessAttributes,
  }
}
