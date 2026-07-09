import type { ShallowRef } from 'vue'
import type { Node as SyntaxNode } from 'web-tree-sitter'
import type { AdapterHandle } from '~/composables/adapters/types'
import type { InterpreterContext } from '~/composables/interpreter/types'
import type { HoverHighlight } from '~/composables/useHoverHighlight'
import { watch } from 'vue'

/** The one slice of the Monaco editor surface the bridge drives. */
interface EditorLike {
  highlightVariable: (variableName: string | null, scopeNode?: SyntaxNode) => void
}

/**
 * Bridge from the address-keyed hover store to the editor's name-keyed
 * variable highlight. Any view that sets `hover.address` (DS cards,
 * allocation rows, byte cells, field-table rows) lights up the owning
 * variable in the code — no per-view name emit chain.
 *
 * Resolution goes through the values lens: `at(addr).root.varName` names the
 * top-level allocation that owns the hovered byte (so a field byte inside a
 * named struct highlights the variable that owns the struct). Anonymous heap
 * roots have `varName: null`, and an unowned/dead byte yields no node — both
 * clear the highlight. MIPS (no values lens) always clears.
 *
 * `context` survives ONLY to supply `currentNode` as the AST scope for
 * highlightVariable (the values lens carries no syntax node). Its burn-down
 * owner is a future editor/scope lens.
 */
export function useEditorHighlightBridge(opts: {
  hover: HoverHighlight
  context: Readonly<InterpreterContext>
  adapter: Readonly<ShallowRef<AdapterHandle>>
  editorRef: Readonly<ShallowRef<EditorLike | null>>
}): void {
  const { hover, context, adapter, editorRef } = opts

  function nameFor(addr: number): string | null {
    return adapter.value.values?.at(addr)?.root.varName ?? null
  }

  watch(hover.address, (addr) => {
    if (addr === null) {
      editorRef.value?.highlightVariable(null)
      return
    }
    editorRef.value?.highlightVariable(nameFor(addr), context.currentNode)
  })
}
