import type { ShallowRef } from 'vue'
import type { Node as SyntaxNode } from 'web-tree-sitter'
import type { AdapterHandle } from '~/composables/adapters/types'
import type { Loc } from '~/composables/adapters/values'
import type { HoverHighlight } from '~/composables/useHoverHighlight'
import { watch } from 'vue'

/** The one slice of the Monaco editor surface the bridge drives. */
interface EditorLike {
  highlightVariable: (variableName: string | null, scopeNode?: SyntaxNode) => void
}

/**
 * Bridge from the Loc-keyed hover store to the editor's name-keyed
 * variable highlight. Any view that sets `hover.loc` (DS cards,
 * allocation rows, byte cells, field-table rows) lights up the owning
 * variable in the code — no per-view name emit chain.
 *
 * Resolution goes through the values lens: `at(loc).root.varName` names the
 * top-level allocation that owns the hovered location (so a field inside a
 * named struct highlights the variable that owns the struct). Anonymous heap
 * roots have `varName: null`, and an unowned/dead location yields no node —
 * both clear the highlight. MIPS (no values lens) always clears.
 *
 * `scopeNode()` supplies the current-language AST node used as the def-use
 * scope for highlightVariable (the values lens carries no syntax node). cpp
 * passes its interpreter `currentNode`; JS passes the node reconstructed from
 * its parse tree at the paused location — WITHOUT it, JS fell back to a regex
 * that matched a variable name INSIDE string literals. Its burn-down owner is
 * a future editor/scope lens.
 */
export function useEditorHighlightBridge(opts: {
  hover: HoverHighlight
  scopeNode: () => SyntaxNode | undefined
  adapter: Readonly<ShallowRef<AdapterHandle>>
  editorRef: Readonly<ShallowRef<EditorLike | null>>
}): void {
  const { hover, scopeNode, adapter, editorRef } = opts

  // Deliberately NOT symbols.nameAt (despite the design doc's original §5
  // table): nameAt structurally excludes caller frames, so hovering a dimmed
  // caller-scope card/byte would stop highlighting its variable. The values
  // root carries the containment-correct name for every scope. Recorded as a
  // design amendment in docs/design/2026-07-09-adapter-contract-v2.md §5.
  function nameFor(loc: Loc): string | null {
    return adapter.value.values?.at(loc)?.root.varName ?? null
  }

  watch(hover.loc, (loc) => {
    if (loc === null) {
      editorRef.value?.highlightVariable(null)
      return
    }
    editorRef.value?.highlightVariable(nameFor(loc), scopeNode())
  })
}
