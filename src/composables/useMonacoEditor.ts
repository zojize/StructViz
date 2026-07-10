import type { Ref } from 'vue'
import type { Node as SyntaxNode } from 'web-tree-sitter'
import { useEventListener } from '@vueuse/core'
// @ts-expect-error: no types
import { constrainedEditor } from 'constrained-editor-plugin'
import * as monaco from 'monaco-editor'
import { computed, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import { registerMipsLanguage } from './monacoMips'

registerMipsLanguage()

interface UseMonacoEditorOptions {
  container: Ref<HTMLElement | null>
  prefixCode?: Ref<string>
  code: Ref<string>
  /**
   * Source language for syntax highlighting. Defaults to 'cpp'. Switching
   *  this (e.g. cpp ⇄ mips ⇄ javascript on the LanguageSwitcher) re-tokenizes
   *  the existing model in place via `setModelLanguage` rather than
   *  recreating the editor. 'javascript' is one of Monaco's built-in
   *  languages (like 'cpp') — no custom tokenizer registration needed
   *  (contrast 'mips', which requires `registerMipsLanguage()` above).
   */
  language?: Ref<'cpp' | 'mips' | 'javascript'>
}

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

/**
 * Find the nearest enclosing function node, or the tree root. Handles both
 * cpp (`function_definition`) and JS (`function_declaration`) so the AST
 * def-use variable highlight scopes correctly in either grammar.
 */
export function findEnclosingFunction(node: SyntaxNode): SyntaxNode {
  let fn: SyntaxNode | null = node
  while (fn && fn.type !== 'function_definition' && fn.type !== 'function_declaration')
    fn = fn.parent
  return fn ?? node.tree.rootNode
}

export function useMonacoEditor(options: UseMonacoEditorOptions) {
  const { container, prefixCode = ref(''), code, language = ref<'cpp' | 'mips' | 'javascript'>('cpp') } = options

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

  function highlightRange(startRow: number, startCol: number, endRow: number, endCol: number, className: string, hoverMessage?: string) {
    decorations.value?.clear()
    decorations.value?.append([{
      range: new monaco.Range(startRow, startCol, endRow, endCol),
      options: {
        isWholeLine: false,
        className,
        ...(hoverMessage ? { hoverMessage: { value: hoverMessage } } : {}),
      },
    }])
  }

  function clearHighlight() {
    decorations.value?.clear()
  }

  // ---- Auto-scroll to function when entering a new scope ----

  let lastFunctionLine: number | undefined

  function highlightCurrentNode(node: SyntaxNode | undefined) {
    if (!node || !editor.value)
      return

    const { startPosition, endPosition } = node
    highlightRange(
      startPosition.row + 1,
      startPosition.column + 1,
      endPosition.row + 1,
      endPosition.column + 1,
      'bg-yellow-500 bg-op-20',
    )

    // Find the enclosing function definition
    let parent = node.parent
    while (parent) {
      if (parent.type === 'function_definition') {
        const funcLine = parent.startPosition.row + 1
        if (lastFunctionLine !== undefined && funcLine !== lastFunctionLine) {
          // Entered a different function — scroll to it
          editor.value.revealLineInCenter(funcLine)
        }
        lastFunctionLine = funcLine
        break
      }
      parent = parent.parent
    }
  }

  function highlightCurrentLine(lineNum: number | undefined) {
    if (!lineNum || !editor.value)
      return
    decorations.value?.clear()
    decorations.value?.append([{
      range: new monaco.Range(lineNum, 1, lineNum, 1),
      options: {
        isWholeLine: true,
        className: 'bg-yellow-500 bg-op-20',
      },
    }])
    editor.value.revealLineInCenterIfOutsideViewport(lineNum)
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

  function highlightError(node: SyntaxNode, message: string) {
    const { startPosition, endPosition } = node
    highlightRange(
      startPosition.row + 1,
      startPosition.column + 1,
      endPosition.row + 1,
      endPosition.column + 1,
      'bg-red-500 bg-op-20',
      message,
    )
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

  function highlightVariable(variableName: string | null, scopeNode?: SyntaxNode) {
    varDecorations.value?.clear()
    if (!variableName || !editor.value)
      return

    // Use AST-based def-use analysis when a scope node is available
    if (scopeNode) {
      const searchRoot = findEnclosingFunction(scopeNode)
      const ids = collectVariableIdentifiers(searchRoot, variableName)

      if (ids.length > 0) {
        varDecorations.value?.append(
          ids.map(id => ({
            range: new monaco.Range(
              id.startPosition.row + 1,
              id.startPosition.column + 1,
              id.endPosition.row + 1,
              id.endPosition.column + 1,
            ),
            options: {
              isWholeLine: false,
              className: 'bg-cyan-500 bg-op-30',
            },
          })),
        )
      }
      return
    }

    // Fallback: regex-based matching when no AST is available
    const model = editor.value.getModel()
    if (!model)
      return

    const matches = model.findMatches(
      `\\b${variableName}\\b`,
      false,
      true,
      true,
      null,
      false,
    )

    if (matches.length > 0) {
      varDecorations.value?.append(
        matches.map(m => ({
          range: m.range,
          options: {
            isWholeLine: false,
            className: 'bg-cyan-500 bg-op-30',
          },
        })),
      )
    }
  }

  return {
    editor: editor as Readonly<typeof editor>,
    completeCode,
    highlightCurrentNode,
    highlightCurrentLine,
    highlightError,
    clearHighlight,
    resetTracking,
    setReadOnly,
    setTemplateCode,
    highlightVariable,
    showForeignCodeZone,
    hideForeignCodeZone,
  }
}
