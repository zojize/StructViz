import type { useCppInterpreter } from './runtime'
import type { AdapterHandle } from '~/language-support/contract/adapter'
import type { SourceLens } from '~/language-support/contract/source'
import { collectVariableIdentifiers, findEnclosingScope, nodeRange } from '~/language-support/sourceIdentifiers'
import { useStatementAddresses } from './statementTargets'

export function createCppSource(adapter: AdapterHandle, cpp: ReturnType<typeof useCppInterpreter>): SourceLens {
  const { context, isActive } = cpp
  const { lhsAddresses, rhsAddresses } = useStatementAddresses(context, isActive)
  return {
    current() {
      const node = context.currentNode
      if (!node)
        return { availability: 'none', range: null }
      return { availability: 'user', range: nodeRange(node), functionLine: findEnclosingScope(node, ['function_definition']).startPosition.row + 1 }
    },
    occurrences(loc) {
      const name = adapter.values?.at(loc)?.root.varName
      const node = context.currentNode
      return name && node ? collectVariableIdentifiers(findEnclosingScope(node, ['function_definition']), name).map(nodeRange) : []
    },
    statement() {
      const targets = (addresses: ReadonlySet<number>) => [...addresses].map(address => ({ kind: 'byte' as const, address, length: 1 }))
      return { reads: targets(rhsAddresses.value), writes: targets(lhsAddresses.value) }
    },
    errorRange: () => context.currentNode ? nodeRange(context.currentNode) : null,
  }
}
