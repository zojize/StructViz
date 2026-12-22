import type { Ref, ShallowRef } from 'vue'
import type { HoverHighlight } from './useHoverHighlight'
import type { AdapterHandle } from '~/language-support/contract/adapter'
import type { SourceRange } from '~/language-support/contract/source'
import type { Loc } from '~/language-support/contract/values'
import { watch } from 'vue'

interface EditorLike {
  highlightVariableRanges: (ranges: readonly SourceRange[]) => void
}

/** Semantic locations go into the language lens; only plain ranges reach Monaco. */
export function useEditorHighlightBridge(opts: {
  location?: Readonly<Ref<Loc | null>>
  hover: HoverHighlight
  adapter: Readonly<ShallowRef<AdapterHandle>>
  editorRef: Readonly<ShallowRef<EditorLike | null>>
}): void {
  watch(() => [(opts.location ?? opts.hover.loc).value, opts.adapter.value, opts.adapter.value.version.value] as const, ([loc, adapter]) => {
    opts.editorRef.value?.highlightVariableRanges(loc ? adapter.source?.occurrences(loc) ?? [] : [])
  })
}
