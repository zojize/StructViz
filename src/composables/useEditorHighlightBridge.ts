import type { ShallowRef } from 'vue'
import type { Node as SyntaxNode } from 'web-tree-sitter'
import type { AdapterHandle } from '~/composables/adapters/types'
import type { InterpreterContext } from '~/composables/interpreter/types'
import type { HoverHighlight } from '~/composables/useHoverHighlight'
import { computed, watch } from 'vue'

/** The one slice of the Monaco editor surface the bridge drives. */
interface EditorLike {
  highlightVariable: (variableName: string | null, scopeNode?: SyntaxNode) => void
}

/**
 * Bridge from the address-keyed hover store to the editor's name-keyed
 * variable highlight. Any view that sets `hover.address` (DS cards,
 * allocation rows, byte cells, field-table rows) lights up the owning
 * in-scope variable in the code — no per-view name emit chain.
 *
 * Resolution: exact address → name hit first, else the hovered address's
 * owning allocation base (so a field byte inside a named struct highlights
 * the variable that owns the struct), else null — which clears any
 * lingering highlight (heap allocations have no name).
 */
export function useEditorHighlightBridge(opts: {
  hover: HoverHighlight
  context: Readonly<InterpreterContext>
  adapter: Readonly<ShallowRef<AdapterHandle>>
  editorRef: Readonly<ShallowRef<EditorLike | null>>
}): void {
  const { hover, context, adapter, editorRef } = opts

  /**
   * Address → in-scope variable name, from the current envStack only.
   * Out-of-scope frames are deliberately excluded: highlightVariable's AST
   * search scopes to the current function, so out-of-scope names could hit
   * unrelated identifiers. Innermost scope wins on address collisions —
   * iterate from the top of the stack and keep the first name seen,
   * mirroring useDsItems' `seen` discipline. The adapter version read is
   * the reactive tap (envStack mutates in place); MIPS has no envStack, so
   * the map is empty there and no editor highlight ever fires.
   */
  const nameByAddress = computed(() => {
    // eslint-disable-next-line ts/no-unused-expressions
    adapter.value.version.value
    const map = new Map<number, string>()
    for (let i = context.envStack.length - 1; i >= 0; i--) {
      for (const [name, entry] of Object.entries(context.envStack[i])) {
        if (!map.has(entry.address))
          map.set(entry.address, name)
      }
    }
    return map
  })

  function nameFor(addr: number): string | null {
    const map = nameByAddress.value
    const exact = map.get(addr)
    if (exact !== undefined)
      return exact
    const alloc = adapter.value.query.findAllocation(addr)
    if (alloc)
      return map.get(alloc.base) ?? null
    return null
  }

  watch(hover.address, (addr) => {
    if (addr === null) {
      editorRef.value?.highlightVariable(null)
      return
    }
    editorRef.value?.highlightVariable(nameFor(addr), context.currentNode)
  })
}
