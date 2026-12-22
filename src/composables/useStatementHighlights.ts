import type { Loc } from '~/language-support/contract/values'
import { computed } from 'vue'
import { useActiveAdapter } from '~/language-support/injection'
import { effectMatches } from '~/visualization/effects'

/** Paused-statement highlights work for byte storage and object identities. */
export function useStatementHighlights() {
  const adapter = useActiveAdapter()
  const statement = computed(() => adapter.value.source?.statement())
  return {
    isRead: (loc: Loc) => effectMatches(statement.value?.reads ?? [], loc, adapter.value.values),
    isWrite: (loc: Loc) => effectMatches(statement.value?.writes ?? [], loc, adapter.value.values),
  }
}
