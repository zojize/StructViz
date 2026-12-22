import type { MaybeRefOrGetter, Ref } from 'vue'
import type { Node as SyntaxNode, Tree } from 'web-tree-sitter'
import type { JsContext } from './runtime/types'
import type { AdapterState } from '~/language-support/contract/adapter'
import type { SourceLens, SourceRange } from '~/language-support/contract/source'
import type { ValuesLens } from '~/language-support/contract/values'
import { toValue } from 'vue'
import { nodeRange } from '~/language-support/sourceIdentifiers'

interface LexicalScope { parent?: LexicalScope, declarations: Map<string, number> }
/** Static lexical resolution, keyed by declaration identity rather than identifier text. */
function bindingOccurrences(tree: Tree): Map<number, SourceRange[]> {
  const scopes = new Map<number, LexicalScope>()
  const occurrences = new Map<number, SourceRange[]>()
  function walk(node: SyntaxNode, outer?: LexicalScope) {
    const functionScope = node.type === 'function_declaration' || node.type === 'method_definition'
    const body = node.type === 'statement_block' && ['function_declaration', 'method_definition'].includes(node.parent?.type ?? '')
    const boundary = node.type === 'program' || functionScope || node.type === 'for_statement' || (node.type === 'statement_block' && !body)
    const scope: LexicalScope = boundary ? { parent: outer, declarations: new Map() } : outer!
    scopes.set(node.id, scope)
    if (functionScope) {
      for (const param of node.childForFieldName('parameters')?.namedChildren ?? []) scope.declarations.set(param.text, param.startIndex)
      if (node.type === 'method_definition')
        scope.declarations.set('this', node.startIndex)
    }
    if (node.type === 'variable_declarator') {
      const name = node.childForFieldName('name')!
      scope.declarations.set(name.text, name.startIndex)
    }
    for (const child of node.namedChildren) walk(child, scope)
  }
  walk(tree.rootNode)
  function collect(node: SyntaxNode) {
    if (['identifier', 'shorthand_property_identifier', 'this'].includes(node.type)) {
      let scope: LexicalScope | undefined = scopes.get(node.id)
      while (scope && !scope.declarations.has(node.text)) scope = scope.parent
      const declaration = scope?.declarations.get(node.text)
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

export function createJsSource(state: AdapterState, values: ValuesLens, tree: MaybeRefOrGetter<Tree | undefined>, code: Ref<string>, context: JsContext): SourceLens {
  let cachedTree: Tree | undefined
  let ranges = new Map<number, SourceRange[]>()
  return {
    current() {
      const line = state.currentLocation?.line
      return line == null
        ? { availability: 'none', range: null }
        : {
            availability: 'user',
            range: { startLine: line, endLine: line, startColumn: 1, endColumn: 1, wholeLine: true },
          }
    },
    occurrences(loc) {
      const currentTree = toValue(tree)
      if (!currentTree)
        return []
      if (currentTree !== cachedTree) {
        cachedTree = currentTree
        ranges = bindingOccurrences(currentTree)
      }
      const at = values.at(loc)
      if (!at)
        return []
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
    statement: () => ({ reads: [], writes: [] }),
    errorRange(at) {
      const currentTree = toValue(tree)
      if (!at || !currentTree)
        return null
      const text = code.value.split('\n')[at.line - 1] ?? ''
      const column = text.length - text.trimStart().length
      const node = currentTree.rootNode.descendantForPosition({ row: at.line - 1, column }, { row: at.line - 1, column: Math.max(column + 1, text.length) })
      return node ? nodeRange(node) : null
    },
  }
}
