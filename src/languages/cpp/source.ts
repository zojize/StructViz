import type { Node as SyntaxNode, Tree } from 'web-tree-sitter'
import type { useCppInterpreter } from './runtime'
import type { CppAccess } from './runtime/types'
import type { AdapterHandle } from '~/language-support/contract/adapter'
import type { SourceLens, SourceRange } from '~/language-support/contract/source'
import { computed } from 'vue'
import { bracketRanges, collectVariableIdentifiers, findEnclosingScope, nodeRange } from '~/language-support/sourceIdentifiers'

// C++ lookup changes at the declaration, even within the same block. Walking
// candidates in source order also keeps earlier uses attached to outer names.
function indexBindings(root: SyntaxNode, name: string) {
  const bindings = new Map<number, number>()
  const ranges = new Map<number, SourceRange[]>()
  for (const id of collectVariableIdentifiers(root, name)) {
    let declarator = id
    while (declarator.parent?.type.endsWith('_declarator') && declarator.parent.childForFieldName('declarator')?.id === declarator.id)
      declarator = declarator.parent
    const parent = declarator.parent
    if (parent?.type === 'declaration' || parent?.type === 'parameter_declaration') {
      const scope = findEnclosingScope(parent, ['compound_statement', 'for_statement', 'function_definition'])
      bindings.set(scope.id, id.startIndex)
      ranges.set(id.startIndex, [])
    }
    for (let scope = parent; scope; scope = scope.parent) {
      const declaration = bindings.get(scope.id)
      if (declaration !== undefined) {
        ranges.get(declaration)!.push(nodeRange(id))
        break
      }
    }
  }
  return ranges
}

function operandRanges({ node }: CppAccess) {
  if (!node)
    return []
  if (node.type === 'subscript_expression') {
    const indices = node.childForFieldName('indices')!
    return bracketRanges(indices, indices.firstNamedChild?.type === 'number_literal')
  }
  if (node.type === 'pointer_expression')
    return [nodeRange(node.childForFieldName('operator')!)]
  return [nodeRange(node)]
}

export function createCppSource(adapter: AdapterHandle, cpp: ReturnType<typeof useCppInterpreter>): SourceLens {
  let cachedTree: Tree | undefined
  const bindings = new Map<string, Map<number, SourceRange[]>>()
  const statement = computed(() => {
    void adapter.version.value
    const accesses = adapter.state.halted ? [] : cpp.context.trace.statement
    const reads = accesses.filter(entry => entry.kind === 'read')
    const writes = accesses.filter(entry => entry.kind === 'write')
    // An operand identifies one cell. A string scan covers every byte it read.
    const cells = (entries: typeof accesses) => {
      const spans = new Map<number, number>()
      for (const { address, length, node } of entries) {
        if (length > 0)
          spans.set(address, Math.max(spans.get(address) ?? 0, node ? 1 : length))
      }
      return Array.from(spans, ([address, length]) => ({ kind: 'byte' as const, address, length }))
    }
    return {
      ranges: { reads: reads.flatMap(operandRanges), writes: writes.flatMap(operandRanges) },
      targets: { reads: cells(reads), writes: cells(writes) },
    }
  })
  return {
    current() {
      void adapter.version.value
      const node = cpp.context.currentNode
      if (!node)
        return { availability: 'none', range: null }
      return { availability: 'user', range: nodeRange(node), functionLine: findEnclosingScope(node, ['function_definition']).startPosition.row + 1, accesses: statement.value.ranges }
    },
    occurrences(loc) {
      const root = adapter.values?.at(loc)?.root
      const name = root?.varName
      const { context } = cpp
      const tree = context.currentNode?.tree
      if (!name) {
        if (root?.scope === 'global') {
          for (const { base, node } of context.stringLiterals.values()) {
            if (base === root.loc.address)
              return [nodeRange(node)]
          }
        }
        return []
      }
      if (!tree)
        return []
      const scopes = [...context.envStack, ...context.callStack.flatMap(frame => frame.env), context.globalEnv]
      const entry = scopes.find(scope => scope[name]?.address === root.loc.address)?.[name]
      if (!entry)
        return []
      if (tree !== cachedTree) {
        bindings.clear()
        cachedTree = tree
      }
      if (!bindings.has(name))
        bindings.set(name, indexBindings(tree.rootNode, name))
      return bindings.get(name)!.get(entry.declaration) ?? []
    },
    statement: () => statement.value.targets,
    errorRange() {
      void adapter.version.value
      return cpp.context.currentNode ? nodeRange(cpp.context.currentNode) : null
    },
  }
}
