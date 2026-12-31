import type { MaybeRefOrGetter, Ref } from 'vue'
import type { Node as SyntaxNode, Tree } from 'web-tree-sitter'
import type { JsContext, JsFieldTarget } from './runtime/types'
import type { AdapterState } from '~/language-support/contract/adapter'
import type { EffectTarget } from '~/language-support/contract/effects'
import type { SourceLens, SourceRange } from '~/language-support/contract/source'
import type { ValuesLens } from '~/language-support/contract/values'
import { computed, toValue } from 'vue'
import { bracketRanges, nodeRange } from '~/language-support/sourceIdentifiers'
import { followingReturnExpression, identifierName } from './runtime/syntax'

interface LexicalScope { parent?: LexicalScope, declarations: Map<string, number> }
/** Static lexical resolution, keyed by declaration identity rather than identifier text. */
function bindingOccurrences(tree: Tree): Map<number, SourceRange[]> {
  const scopes = new Map<number, LexicalScope>()
  const followingScopes = new Map<number, LexicalScope>()
  const occurrences = new Map<number, SourceRange[]>()
  function walk(node: SyntaxNode, outer?: LexicalScope) {
    const functionScope = node.type === 'function_declaration' || node.type === 'method_definition'
    const body = node.type === 'statement_block' && ['function_declaration', 'method_definition'].includes(node.parent?.type ?? '')
    const boundary = node.type === 'program' || functionScope || node.type === 'for_statement' || (node.type === 'statement_block' && !body)
    const scope: LexicalScope = boundary ? { parent: outer, declarations: new Map() } : outer!
    scopes.set(node.id, scope)
    if (node.type === 'function_declaration' || node.type === 'class_declaration') {
      const name = node.childForFieldName('name')
      if (name)
        outer?.declarations.set(identifierName(name), name.startIndex)
    }
    if (functionScope) {
      for (const param of node.childForFieldName('parameters')?.namedChildren ?? []) {
        if (param.type === 'identifier' || param.type === 'undefined')
          scope.declarations.set(identifierName(param), param.startIndex)
      }
      if (node.type === 'method_definition')
        scope.declarations.set('this', node.startIndex)
    }
    if (node.type === 'variable_declarator') {
      const name = node.childForFieldName('name')!
      if (name.type === 'identifier' || name.type === 'undefined')
        scope.declarations.set(identifierName(name), name.startIndex)
    }
    for (const child of node.namedChildren) {
      if (node.type === 'statement_block') {
        // An expression after a bare return belongs to this block even
        // when the parser nests it inside one or more unbraced loops.
        const following = followingReturnExpression(child)
        if (following)
          followingScopes.set(following.id, scope)
      }
      walk(child, followingScopes.get(child.id) ?? scope)
    }
  }
  walk(tree.rootNode)
  function collect(node: SyntaxNode) {
    if (['identifier', 'undefined', 'shorthand_property_identifier', 'this'].includes(node.type)) {
      const name = identifierName(node)
      let scope: LexicalScope | undefined = scopes.get(node.id)
      while (scope && !scope.declarations.has(name)) scope = scope.parent
      const declaration = scope?.declarations.get(name)
      if (declaration !== undefined) {
        const ranges = occurrences.get(declaration) ?? []
        ranges.push(nodeRange(node))
        occurrences.set(declaration, ranges)
      }
    }
    for (const child of node.namedChildren) collect(child)
  }
  collect(tree.rootNode)
  return occurrences
}

export function valueTarget({ loc, path }: JsFieldTarget): EffectTarget {
  return { kind: 'value', loc, path }
}

export function createJsSource(state: AdapterState, values: ValuesLens, tree: MaybeRefOrGetter<Tree | undefined>, code: Ref<string>, getContext: () => JsContext): SourceLens {
  let cachedTree: Tree | undefined
  let ranges = new Map<number, SourceRange[]>()
  const statement = computed(() => {
    const context = getContext()
    const reads: EffectTarget[] = []
    const writes: EffectTarget[] = []
    const accesses = { reads: [] as SourceRange[], writes: [] as SourceRange[] }
    const node = state.currentLocation && !state.halted ? context.currentNode : undefined
    if (node) {
      const highlightedReads = new Set<number>()
      for (const access of context.statementAccesses) {
        const kind = access.kind === 'read' ? 'reads' : 'writes'
        const targets = kind === 'reads' ? reads : writes
        targets.push(valueTarget(access.target))
        // A single operand can read a whole array during conversion.
        if (access.kind === 'read') {
          if (highlightedReads.has(access.node.id))
            continue
          highlightedReads.add(access.node.id)
        }
        if (access.node.type === 'subscript_expression') {
          const index = access.node.childForFieldName('index')
          accesses[kind].push(...bracketRanges(access.node, index?.type === 'number' || index?.type === 'string'))
        }
        else {
          accesses[kind].push(nodeRange(access.node))
        }
      }
    }
    return { range: node ? nodeRange(node) : null, accesses, targets: { reads, writes } }
  })
  return {
    current() {
      const { range, accesses } = statement.value
      return range ? { availability: 'user', range, accesses } : { availability: 'none', range: null }
    },
    occurrences(loc) {
      const context = getContext()
      const currentTree = toValue(tree)
      const at = values.at(loc)
      if (!currentTree || !at)
        return []
      if (currentTree !== cachedTree) {
        cachedTree = currentTree
        ranges = bindingOccurrences(currentTree)
      }
      if ((context.currentNode?.type === 'return_statement' || context.currentNode?.type === 'return') && values.scopes?.().some(scope => scope.returnValue === at)) {
        return [nodeRange(context.currentNode.namedChildren.find(child => child.type !== 'comment') ?? context.currentNode)]
      }
      for (const frame of context.frames) {
        for (const scope of frame.scopes) {
          for (const binding of scope.values()) {
            if (binding.loc?.key === loc.key && binding.declaration)
              return ranges.get(binding.declaration.startIndex) ?? []
          }
        }
      }
      // An object has no single binding. Its live reference holders supply context.
      const refs = values.referrersOf(at.root.loc)
      const result = refs.flatMap(ref => ref.root.varName ? this.occurrences(ref.loc) : [])
      return result.filter((range, i) => result.findIndex(other => other.startLine === range.startLine && other.startColumn === range.startColumn) === i)
    },
    statement: () => statement.value.targets,
    errorRange(at) {
      const currentTree = toValue(tree)
      if (!at || !currentTree)
        return null
      const failed = getContext().currentNode
      if (failed && failed.startPosition.row + 1 === at.line && failed.startPosition.column + 1 === at.column)
        return nodeRange(failed)
      const text = code.value.split('\n')[at.line - 1] ?? ''
      const column = text.length - text.trimStart().length
      const node = currentTree.rootNode.descendantForPosition({ row: at.line - 1, column }, { row: at.line - 1, column: Math.max(column + 1, text.length) })
      return node ? nodeRange(node) : null
    },
  }
}
