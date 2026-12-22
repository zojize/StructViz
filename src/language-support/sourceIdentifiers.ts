import type { Node as SyntaxNode } from 'web-tree-sitter'
import type { SourceLocation } from './contract/adapter'
import type { SourceRange } from './contract/source'

/**
 * Walk a Tree-sitter subtree and collect all `identifier` nodes matching the
 * given name. This naturally excludes field accesses (`field_identifier` after
 * `->` / `.`) and struct field declarations.
 */
export function collectVariableIdentifiers(root: SyntaxNode, variableName: string): SyntaxNode[] {
  const ids: SyntaxNode[] = []
  const walk = (n: SyntaxNode) => {
    if (n.type === 'identifier' && n.text === variableName)
      ids.push(n)
    for (let i = 0; i < n.childCount; i++)
      walk(n.child(i)!)
  }
  walk(root)
  return ids
}

/** Find the nearest enclosing language-defined scope, or the tree root. */
export function findEnclosingScope(node: SyntaxNode, scopeTypes: readonly string[]): SyntaxNode {
  let scope: SyntaxNode | null = node
  while (scope && !scopeTypes.includes(scope.type))
    scope = scope.parent
  return scope ?? node.tree.rootNode
}

export function nodeRange(node: SyntaxNode): SourceRange {
  return { startLine: node.startPosition.row + 1, startColumn: node.startPosition.column + 1, endLine: node.endPosition.row + 1, endColumn: node.endPosition.column + 1 }
}

export function nodeLocation(node?: SyntaxNode): SourceLocation | null {
  if (!node)
    return null
  return { line: node.startPosition.row + 1, column: node.startPosition.column + 1, length: node.endIndex - node.startIndex }
}

/** The brackets denote the selected slot. Nested index expressions have their own effects. */
export function bracketRanges(node: SyntaxNode, literal: boolean): SourceRange[] {
  const open = node.children.find(child => child.type === '[')
  const close = node.lastChild
  if (!open || close?.type !== ']')
    return [nodeRange(node)]
  const first = nodeRange(open)
  const last = nodeRange(close)
  return literal ? [{ ...first, endLine: last.endLine, endColumn: last.endColumn }] : [first, last]
}
