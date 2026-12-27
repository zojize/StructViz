import type { Ref } from 'vue'
import type { SourceContext, SourceRange } from '~/language-support/contract/source'
import { useEventListener } from '@vueuse/core'
import * as monaco from 'monaco-editor'
import { onMounted, onUnmounted, shallowRef, watch } from 'vue'

interface UseMonacoEditorOptions {
  container: Ref<HTMLElement | null>
  documentKey: Ref<string>
  code: Ref<string>
  language: Ref<string>
}

export function useMonacoEditor(options: UseMonacoEditorOptions) {
  const { container, documentKey, code, language } = options

  const editor = shallowRef<monaco.editor.IStandaloneCodeEditor>()
  const decorations = shallowRef<monaco.editor.IEditorDecorationsCollection>()
  let applyingSource = false
  const documents = new Map<string, {
    model: monaco.editor.ITextModel
    view?: monaco.editor.ICodeEditorViewState | null
  }>()

  // Models own Monaco's undo stacks. Keep one per open draft, including
  // a separate one for the shared copy even when its language matches.
  function activeDocument() {
    let document = documents.get(documentKey.value)
    if (!document) {
      document = { model: monaco.editor.createModel(code.value, language.value) }
      documents.set(documentKey.value, document)
    }
    return document
  }

  // ---- Setup ----

  onMounted(() => {
    const editorInstance = monaco.editor.create(container.value!, {
      model: activeDocument().model,
      automaticLayout: true,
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

    editorInstance.onDidChangeModelContent(() => {
      if (applyingSource)
        return
      decorations.value?.clear()
      code.value = editorInstance.getValue()
    })
  })

  watch([documentKey, code], ([key, text], [previousKey, previousText]) => {
    const ed = editor.value
    if (!ed)
      return
    // The first keystroke turns an example into a draft. Move its model too,
    // so the caret and undo stack stay with the program being edited.
    if (previousKey === `preview:${key}` && text !== previousText && ed.getValue() === text) {
      documents.get(key)?.model.dispose()
      documents.set(key, documents.get(previousKey)!)
      documents.delete(previousKey)
      return
    }
    const document = activeDocument()
    if (key !== previousKey) {
      documents.get(previousKey)!.view = ed.saveViewState()
      ed.setModel(document.model)
      if (document.view)
        ed.restoreViewState(document.view)
    }
    if (document.model.getValue() !== text) {
      // Monaco normalizes line endings to the model. Loading an example can
      // therefore emit different text, but must never save it as a user edit.
      applyingSource = true
      try {
        // Loading another example or a newer draft from another tab is not an undoable edit.
        document.model.setValue(text)
      }
      finally {
        applyingSource = false
      }
      ed.setPosition({ lineNumber: 1, column: 1 })
      ed.setScrollTop(0)
    }
  })

  onUnmounted(() => {
    editor.value?.dispose()
    for (const { model } of documents.values())
      model.dispose()
  })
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
    highlightCurrentRange,
    highlightError,
    clearHighlight,
    resetTracking,
    setReadOnly,
    highlightVariableRanges,
    showForeignCodeZone,
    hideForeignCodeZone,
  }
}
