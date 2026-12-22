import type { Ref } from 'vue'
import type { SourceContext, SourceRange } from '~/language-support/contract/source'
import { useEventListener } from '@vueuse/core'
// @ts-expect-error: no types
import { constrainedEditor } from 'constrained-editor-plugin'
import * as monaco from 'monaco-editor'
import { computed, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'

interface UseMonacoEditorOptions {
  container: Ref<HTMLElement | null>
  prefixCode?: Ref<string>
  code: Ref<string>
  language: Ref<string>
}

export function useMonacoEditor(options: UseMonacoEditorOptions) {
  const { container, prefixCode = ref(''), code, language } = options

  const editor = shallowRef<monaco.editor.IStandaloneCodeEditor>()
  const decorations = shallowRef<monaco.editor.IEditorDecorationsCollection>()
  const completeCode = computed(() => prefixCode.value + code.value)

  // ---- Setup ----

  onMounted(() => {
    const editorInstance = monaco.editor.create(container.value!, {
      value: completeCode.value,
      automaticLayout: true,
      language: language.value,
      minimap: { enabled: false },
      fontSize: 13,
      lineHeight: 20,
      padding: { top: 8 },
      scrollBeyondLastLine: false,
      renderLineHighlight: 'gutter',
    })
    editor.value = editorInstance
    decorations.value = editorInstance.createDecorationsCollection()
    // The alert, output and phone tabs can resize the editor after a step.
    // Reveal the same statement in the new viewport without moving the caret.
    editorInstance.onDidLayoutChange(({ width, height }) => {
      const span = decorations.value?.getRange(0)
      if (span && width && height)
        editorInstance.revealRangeInCenterIfOutsideViewport(span)
    })

    const model = editorInstance.getModel()!
    const constrained = constrainedEditor(monaco)
    constrained.initializeIn(editorInstance)
    const prefixLines = prefixCode.value.split('\n')
    const codeLines = code.value.split('\n')
    const constrainedModel = constrained.addRestrictionsTo(model, [{
      range: [
        prefixLines.length,
        1,
        prefixLines.length + codeLines.length - 1,
        codeLines.at(-1)!.length + 1,
      ],
      allowMultiline: true,
      label: 'code',
    }])

    model.onDidChangeContent(() => {
      decorations.value?.clear()
      code.value = constrainedModel.getValueInEditableRanges().code
    })
  })

  // Re-tokenize the existing model when the caller's language changes (e.g.
  // the LanguageSwitcher toggling cpp ⇄ mips) instead of recreating the
  // editor. `immediate: false` — the editor's initial `create()` call above
  // already used `language.value`'s value at mount time.
  watch(language, (lang) => {
    const model = editor.value?.getModel()
    if (model)
      monaco.editor.setModelLanguage(model, lang)
  })

  // Update constrained ranges when prefix changes (singly ↔ doubly)
  watch(prefixCode, (pfx) => {
    if (!editor.value)
      return
    const prefixLines = pfx.split('\n')
    const codeLines = code.value.split('\n')
    const model = editor.value.getModel() as any
    model.updateRestrictions([])
    editor.value.setValue(completeCode.value)
    model.updateRestrictions([{
      range: [
        prefixLines.length,
        1,
        prefixLines.length + codeLines.length - 1,
        codeLines.at(-1)!.length + 1,
      ],
      allowMultiline: true,
      label: 'code',
    }])
    code.value = model.getValueInEditableRanges().code
  })

  onUnmounted(() => editor.value?.dispose())
  useEventListener('resize', () => editor.value?.layout({} as any))

  // ---- Highlighting ----

  function clearHighlight() {
    decorations.value?.clear()
  }

  // ---- Auto-scroll to function when entering a new scope ----

  let lastFunctionLine: number | undefined

  function highlightCurrentRange(range: SourceRange, functionLine?: number, accesses?: SourceContext['accesses']) {
    if (!editor.value)
      return
    const highlights: monaco.editor.IModelDeltaDecoration[] = [{
      range: new monaco.Range(range.startLine, range.startColumn, range.endLine, range.endColumn),
      options: { isWholeLine: range.wholeLine ?? false, className: 'bg-yellow-500 bg-op-20' },
    }]
    for (const kind of ['reads', 'writes'] as const) {
      const seen = new Set<string>()
      for (const operand of accesses?.[kind] ?? []) {
        const span = new monaco.Range(operand.startLine, operand.startColumn, operand.endLine, operand.endColumn)
        if (seen.has(span.toString()))
          continue
        seen.add(span.toString())
        highlights.push({ range: span, options: { inlineClassName: kind === 'reads' ? 'operand-read' : 'operand-write' } })
      }
    }
    decorations.value?.set(highlights)
    if (functionLine !== undefined) {
      if (lastFunctionLine !== undefined && functionLine !== lastFunctionLine)
        editor.value.revealLineInCenter(functionLine)
      lastFunctionLine = functionLine
    }
    editor.value.revealLineInCenterIfOutsideViewport(range.startLine)
  }

  /**
   * Foreign-code zone widget — used to surface SPIM trap-handler /
   *  exception-handler instructions that exist outside the user's source
   *  but are running on the simulator. The widget is a Monaco view zone
   *  anchored just below `afterLine`; the caller refreshes its DOM
   *  contents on each step (PC moves to next instruction).
   */
  let zoneId: string | null = null
  let zoneDom: HTMLDivElement | null = null

  function showForeignCodeZone(afterLine: number, html: string) {
    const ed = editor.value
    if (!ed)
      return
    if (!zoneDom) {
      zoneDom = document.createElement('div')
      zoneDom.className = 'foreign-code-zone'
    }
    zoneDom.innerHTML = html
    if (zoneId === null) {
      ed.changeViewZones((accessor) => {
        zoneId = accessor.addZone({
          afterLineNumber: afterLine,
          // Height in editor lines; height in pixels also computed so
          // Monaco can lay it out before measuring DOM.
          heightInLines: 7,
          domNode: zoneDom!,
        })
      })
    }
    else {
      // Already open — update the anchor in case the user line changed
      // (e.g. PC re-entered foreign code from a different user instruction).
      ed.changeViewZones((accessor) => {
        accessor.removeZone(zoneId!)
        zoneId = accessor.addZone({
          afterLineNumber: afterLine,
          heightInLines: 7,
          domNode: zoneDom!,
        })
      })
    }
  }

  function hideForeignCodeZone() {
    const ed = editor.value
    if (!ed || zoneId === null)
      return
    ed.changeViewZones((accessor) => {
      accessor.removeZone(zoneId!)
    })
    zoneId = null
  }

  function highlightError(range: SourceRange, message: string) {
    const span = new monaco.Range(range.startLine, range.startColumn, range.endLine, range.endColumn)
    decorations.value?.set([{
      range: span,
      options: { inlineClassName: 'execution-error', hoverMessage: { value: message } },
    }])
    editor.value?.revealRangeInCenterIfOutsideViewport(span)
  }

  function resetTracking() {
    lastFunctionLine = undefined
  }

  function setReadOnly(readOnly: boolean) {
    editor.value?.updateOptions({ readOnly })
  }

  function setTemplateCode(templateCode: string) {
    const model = editor.value?.getModel() as any
    if (model)
      model.updateValueInEditableRanges({ code: templateCode })
  }

  // ---- Variable highlight (secondary decorations, e.g. on stack hover) ----

  const varDecorations = shallowRef<monaco.editor.IEditorDecorationsCollection>()

  // Initialize secondary decoration collection after editor is mounted
  watch(editor, (ed) => {
    if (ed)
      varDecorations.value = ed.createDecorationsCollection()
  })

  function highlightVariableRanges(ranges: readonly SourceRange[]) {
    varDecorations.value?.clear()
    varDecorations.value?.append(ranges.map(range => ({
      range: new monaco.Range(range.startLine, range.startColumn, range.endLine, range.endColumn),
      options: { isWholeLine: false, className: 'bg-cyan-500 bg-op-30' },
    })))
  }

  return {
    editor: editor as Readonly<typeof editor>,
    completeCode,
    highlightCurrentRange,
    highlightError,
    clearHighlight,
    resetTracking,
    setReadOnly,
    setTemplateCode,
    highlightVariableRanges,
    showForeignCodeZone,
    hideForeignCodeZone,
  }
}
