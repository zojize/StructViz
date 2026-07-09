<script setup lang="ts">
import type { Language as AppLanguage } from '~/components/LanguageSwitcher.vue'
import type { AdapterHandle } from '~/composables/adapters/types'
import type { MemoryDiff, MemorySnapshot } from '~/composables/useMemoryDiff'
import { useHead } from '@unhead/vue'
import { onClickOutside, useClipboard, useIntervalFn, useLocalStorage, useMediaQuery, useTimeoutFn } from '@vueuse/core'
import { compressToEncodedURIComponent, decompressFromEncodedURIComponent } from 'lz-string'
import { computed, markRaw, readonly, shallowRef, useTemplateRef, watch } from 'vue'
import { Language, Parser } from 'web-tree-sitter'
import DataStructureView from '~/components/DataStructureView.vue'
import DesktopLayout from '~/components/DesktopLayout.vue'
import DetailPanel from '~/components/DetailPanel.vue'
import DisassemblyView from '~/components/DisassemblyView.vue'
import ErrorToast from '~/components/ErrorToast.vue'
import InfoModal from '~/components/InfoModal.vue'
import LanguageSwitcher from '~/components/LanguageSwitcher.vue'
import MemoryMap from '~/components/MemoryMap/MemoryMap.vue'
import MobileLayout from '~/components/MobileLayout.vue'
import MonacoEditor from '~/components/MonacoEditor.vue'
import Terminal from '~/components/Terminal.vue'
import { useCppAdapter } from '~/composables/adapters/cpp'
import { useJsSpimAdapter } from '~/composables/adapters/jsspim'
import { provideAdapterRegistry } from '~/composables/adapters/registry'
import { layoutToType } from '~/composables/interpreter/layout'
import { useCppInterpreter } from '~/composables/useCppInterpreter'
import { useEditorHighlightBridge } from '~/composables/useEditorHighlightBridge'
import { provideHoverHighlight } from '~/composables/useHoverHighlight'
import { provideInterpreterContext } from '~/composables/useInterpreterContext'
import { snapshotSpace, useMemoryDiff } from '~/composables/useMemoryDiff'
import { usePointerGraph } from '~/composables/usePointerGraph'
import { useStatementAddresses } from '~/composables/useStatementAddresses'
import { lastStepWrittenBytes } from '~/composables/useStepHighlights'
import 'splitpanes/dist/splitpanes.css'

useHead({
  title: 'StructViz',
  meta: [{ name: 'description', content: 'Interactive C++ data structure visualizer' }],
})

const queryParams = new URLSearchParams(window.location.search)

// ---- Templates (all self-contained with their own struct definitions) ----

const templateFileRe = /([^/]+)\.cpp$/

const templates = Object.fromEntries(Object.entries(
  import.meta.glob('~/templates/general/*.cpp', { eager: true, import: 'default', query: '?raw' }),
).map(([path, code]) => [path.match(templateFileRe)![1], code] as [string, string]))

const cppTemplateNames = Object.keys(templates)
const selectedCppTemplate = useLocalStorage('selected-template', 'singly-insertBack')

const mipsTemplates = Object.fromEntries(Object.entries(
  import.meta.glob('~/templates/mips/*.s', { eager: true, import: 'default', query: '?raw' }),
).map(([path, code]) => [path.match(/([^/]+)\.s$/)![1], code] as [string, string]))
const mipsTemplateNames = Object.keys(mipsTemplates)
const selectedMipsTemplate = useLocalStorage('selected-mips-template', 'sum-1-to-n')

const language = useLocalStorage<AppLanguage>('selected-language', 'cpp')

// Legacy migration: 'mips-spim' merged into 'mips' when the hand-written
// subset engine was removed (SPIM is now the only MIPS engine).
if ((language.value as string) === 'mips-spim')
  language.value = 'mips'

// Legacy migration: the 'array-sum-spim' template was renamed 'array-sum' in
// the engine consolidation; stale stored selections would otherwise resolve
// to an empty template.
if (selectedMipsTemplate.value === 'array-sum-spim')
  selectedMipsTemplate.value = 'array-sum'

const isMipsLike = computed(() => language.value === 'mips')
const selectedTemplateName = computed({
  get: () => isMipsLike.value ? selectedMipsTemplate.value : selectedCppTemplate.value,
  set: (v) => {
    if (isMipsLike.value)
      selectedMipsTemplate.value = v
    else selectedCppTemplate.value = v
  },
})

function templateSourceFor(lang: AppLanguage, name: string): string {
  if (lang === 'mips')
    return mipsTemplates[name] ?? ''
  return templates[name] ?? ''
}

const code = useLocalStorage('code', templateSourceFor(language.value, selectedTemplateName.value))
if (queryParams.has('code')) {
  const queryCode = queryParams.get('code')!
  let userCode = decompressFromEncodedURIComponent(queryCode)
  if (!userCode)
    userCode = decompressFromEncodedURIComponent(decodeURIComponent(queryCode))
  code.value = userCode
}

const editorRef = useTemplateRef<InstanceType<typeof MonacoEditor>>('editor-ref')
const desktopLayoutRef = useTemplateRef<InstanceType<typeof DesktopLayout>>('desktop-layout')
const mobileLayoutRef = useTemplateRef<InstanceType<typeof MobileLayout>>('mobile-layout')

// ---- Tree-Sitter ----

const parser = shallowRef<Parser>(undefined!)
const cpp = shallowRef<Language>()
Parser.init().then(() => Language.load('tree-sitter-cpp.wasm')).then((language) => {
  const p = new Parser()
  p.setLanguage(language)
  cpp.value = language
  parser.value = p
})

const tree = computed(() => {
  // Tree-sitter is a cpp-only concern; MIPS has no syntax tree (SPIM drives
  // line highlighting from disassembly annotations instead).
  if (language.value !== 'cpp' || !parser.value)
    return undefined
  const result = parser.value.parse(code.value)
  return result ? markRaw(result) : undefined
})

// ---- Interpreter ----

const cppInterp = useCppInterpreter(tree)
const { setEndianness: cppSetEndianness, context, isActive } = cppInterp

function setEndianness(e: 'le' | 'be') {
  // SPIM is fixed little-endian; only cpp exposes an endianness toggle.
  if (language.value === 'cpp')
    cppSetEndianness(e)
}

provideInterpreterContext(context, setEndianness)

// Adapter registry — runs in parallel with the legacy context provide
// during migration. Components migrate to useActiveAdapter() one by one;
// the legacy provide is dropped in a later task once nothing reads it.
//
// Uses shallowRef (not computed/Ref) because Vue deep-unwraps nested refs
// in Ref<T> at the type level — and AdapterHandle has version/recentEvents
// as nested refs. shallowRef preserves the inner ref types intact.
// Pass the existing interpreter instances so the adapter wraps the same
// state the step button advances (not a separate copy).
const cppAdapter = useCppAdapter(cppInterp)
const jsspimAdapter = useJsSpimAdapter(code)
function pickAdapter(lang: AppLanguage): AdapterHandle {
  return lang === 'mips' ? jsspimAdapter : cppAdapter
}
const activeAdapter = shallowRef<AdapterHandle>(pickAdapter(language.value))
watch(language, (lang) => {
  activeAdapter.value = pickAdapter(lang)
})
provideAdapterRegistry(activeAdapter)

/** True when the active language has live execution (not halted / pre-init).
 *  SPIM has no underlying composable, so we read adapter state directly; cpp
 *  falls through to the interpreter's isActive ref. */
function activeIsActive(): boolean {
  return language.value === 'mips' ? !jsspimAdapter.state.halted : cppInterp.isActive.value
}

/** Reset execution state through the active adapter. cppAdapter.reset()
 *  resets the underlying interpreter (calls cpp.reset()) and jsspimAdapter
 *  re-assembles, so a single adapter-level call covers both engines. */
function activeReset(): void {
  activeAdapter.value.reset()
}

/** Terminal pane visibility. Hidden by default; auto-opens on first
 *  stdout/error so the editor area stays uncluttered for cpp programs
 *  that don't print. User can dismiss via the X button; subsequent
 *  output reopens it. Reset and language switch hide the terminal. */
const terminalVisible = shallowRef(false)
watch(
  () => activeAdapter.value.state.stdout || activeAdapter.value.state.error?.message,
  (val) => {
    if (val)
      terminalVisible.value = true
  },
)

const previousSnapshot = shallowRef<MemorySnapshot | null>(null)
const memoryDiff = useMemoryDiff(
  () => context.memory.space,
  previousSnapshot,
) satisfies { value: MemoryDiff }
const changedAddresses = computed<ReadonlySet<number>>(() => {
  // SPIM writes come from the adapter's event stream; the snapshot-diff
  // machinery below only tracks the cpp arena.
  if (language.value === 'mips') {
    // eslint-disable-next-line ts/no-unused-expressions
    activeAdapter.value.version.value
    return lastStepWrittenBytes(activeAdapter.value.recentEvents.value)
  }
  const set = new Set<number>()
  for (const { start, end } of memoryDiff.value.changedRanges) {
    for (let i = start; i < end; i++)
      set.add(i)
  }
  return readonly(set)
})
const { lhsAddresses, rhsAddresses } = useStatementAddresses(context, isActive)
const selectedAddress = shallowRef<number | null>(null)
/** Byte address selected via a click in the ByteMap view (null when using AllocationMap). */
const selectedByteAddress = shallowRef<number | null>(null)
/** Byte-level detail for the selected byte address, computed for FieldTable. */
const selectedByteDetail = computed(() => {
  const addr = selectedByteAddress.value
  if (addr === null)
    return null
  // eslint-disable-next-line ts/no-unused-expressions
  activeAdapter.value.version.value
  const q = activeAdapter.value.query
  const d = q.describeByte(addr)
  if (!d)
    return null
  return {
    address: addr,
    byte: q.readByte(addr) ?? 0,
    path: d.path,
    leafType: d.leafType,
    isPadding: d.isPadding,
  }
})
/**
 * Raw byte info for any selected byte — includes the cases where there's no
 * live allocation backing it (MIPS sw target, dead-allocation byte, or
 * uninitialized byte the user clicked to inspect). Always non-null when a
 * byte is selected; the detail pane uses it as the fallback when there's no
 * typed FieldTable to render.
 */
const selectedRawByte = computed(() => {
  const addr = selectedByteAddress.value
  if (addr === null)
    return null
  // eslint-disable-next-line ts/no-unused-expressions
  activeAdapter.value.version.value
  const q = activeAdapter.value.query
  // Word value: register machines only (MIPS) — the cpp arena has its own
  // typed FieldTable path for multi-byte values. Little-endian assembly from
  // 4 individual byte reads; null if any byte in the word is unreadable
  // (out of the mapped address space).
  let word: { base: number, hex: string, int: number } | null = null
  if (activeAdapter.value.state.registerNames.length > 0) {
    const base = (addr & ~3) >>> 0
    let v = 0
    let ok = true
    for (let i = 0; i < 4; i++) {
      const b = q.readByte(base + i)
      if (b === null) {
        ok = false
        break
      }
      v |= b << (i * 8)
    }
    if (ok)
      word = { base, hex: `0x${(v >>> 0).toString(16).padStart(8, '0')}`, int: v | 0 }
  }
  return { address: addr, byte: q.readByte(addr) ?? 0, isWritten: q.isByteWritten(addr), word }
})
/** Resolved type for the selected address, derived from its allocation layout. */
const selectedAlloc = computed(() => {
  if (selectedAddress.value === null)
    return null
  // eslint-disable-next-line ts/no-unused-expressions
  activeAdapter.value.version.value
  return activeAdapter.value.query.findAllocation(selectedAddress.value)
})
const selectedType = computed(() => selectedAlloc.value ? layoutToType(selectedAlloc.value) : null)

// Provide the shared hover-highlight store. Descendants (MemoryMap,
// DataStructureView, FieldTable) inject via useHoverHighlight() instead of
// round-tripping hover state through props/emits.
const hover = provideHoverHighlight()

// Editor variable-highlighting derives from the hover store: any view that
// sets hover.address lights up the owning in-scope variable in the code.
// Replaces the old per-view name-string emit chain.
useEditorHighlightBridge({ hover, context, adapter: activeAdapter, editorRef })

const executionError = shallowRef<{ message: string, line?: number } | null>(null)

// ---- Current line highlighting ----

watch(() => context.currentNode, (node) => {
  if (!node || !isActive.value)
    return
  editorRef.value?.highlightCurrentNode(node)
})

// JsSpim line highlight — and foreign-code zone widget when execution
// leaves user code (kernel exception handler, startup trap handler).
//
// `currentLocation.line` from the adapter is parsed from `; LINE:` source
// annotations in the disassembly. For user-typed lines it's a valid input.s
// line; for SPIM's bundled trap handler it points past input.s's end; for
// kernel handler addresses there's no annotation at all so it's null.
//
// 0 means "no user line entered yet" — Monaco view zones treat
// afterLineNumber: 0 as "before line 1", which is the right anchor for
// the startup trap handler (runs before any user instruction).
let lastUserLine = 0
watch(
  () => language.value === 'mips'
    ? [activeAdapter.value.state.currentLocation?.line, activeAdapter.value.version.value] as const
    : undefined,
  (val) => {
    if (!val || language.value !== 'mips')
      return
    const [line] = val
    const userLineCount = code.value.split('\n').length
    const inForeignCode = line == null || line > userLineCount
    if (!inForeignCode && line) {
      lastUserLine = line
      editorRef.value?.highlightCurrentLine(line)
      editorRef.value?.hideForeignCodeZone()
      return
    }
    // In foreign code — render the zone widget anchored under the last
    // user line we visited.
    const adapterPc = (() => {
      try {
        return activeAdapter.value.query.readRegister('$pc') >>> 0
      }
      catch {
        return null
      }
    })()
    if (adapterPc == null)
      return
    const window = activeAdapter.value.query.disassembleWindow?.(adapterPc, 3, 3)
    if (!window || window.length === 0) {
      editorRef.value?.hideForeignCodeZone()
      return
    }
    const isKernel = adapterPc >= 0x80000000
    const headerLabel = isKernel ? 'kernel exception handler' : 'startup trap handler'
    const lines = window.map((entry) => {
      const cls = entry.address === adapterPc
        ? 'foreign-code-zone-line current'
        : 'foreign-code-zone-line'
      return `<div class="${cls}">${escapeHtml(entry.text)}</div>`
    }).join('')
    const html = `<div class="foreign-code-zone-header">${headerLabel} · pc=0x${adapterPc.toString(16).padStart(8, '0')}</div>${lines}`
    editorRef.value?.showForeignCodeZone(lastUserLine, html)
  },
)

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, c => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    '\'': '&#39;',
  }[c]!))
}

// ---- Speed control ----

const speedMs = useLocalStorage('sim-speed', 200)
const { resume, pause, isActive: running } = useIntervalFn(handleStep, speedMs, { immediate: false, immediateCallback: true })
watch(running, r => editorRef.value?.setReadOnly(r))

// ---- E2E snapshot hook (dev only — runtime-gated) ----
// Exposes the canonical "what do the three views show" state for Playwright
// to diff against a per-template golden JSON. `isRunning` reflects the Run
// interval (true while playback is looping), distinct from interpreter
// `isActive` which stays true for the whole session.
if (import.meta.env.DEV) {
  const pointerGraph = usePointerGraph(context)
  const addr = (n: number) => `0x${n.toString(16).padStart(4, '0')}`
  ;(window as unknown as { __viz: unknown }).__viz = {
    templates: cppTemplateNames,
    isRunning: () => running.value,
    isActive: () => isActive.value,
    snapshot() {
      // eslint-disable-next-line ts/no-unused-expressions
      context.memoryVersion // read for stability across reactive cycles
      const allocs = [...context.memory.space.allocations.values()]
        .filter(a => !a.dead && a.base !== 0)
        .sort((a, b) => a.base - b.base)
        .map(a => ({
          base: addr(a.base),
          size: a.size,
          region: a.region,
          layout: a.layout.kind === 'struct'
            ? `struct ${a.layout.structName}`
            : a.layout.kind === 'array'
              ? `array[${a.layout.length}]`
              : 'scalar',
        }))
      const liveBytes: Record<string, string> = {}
      for (const a of allocs) {
        const base = Number.parseInt(a.base, 16)
        liveBytes[a.base] = Array.from(
          context.memory.space.buffer.slice(base, base + a.size),
        ).map(b => b.toString(16).padStart(2, '0')).join(' ')
      }
      const g = pointerGraph.value
      const allEdges = [
        ...g.trees.flatMap(t => t.edges),
        ...g.trees.flatMap(t => t.cycleEdges),
        ...g.danglingEdges,
        ...g.extraEdges,
        ...g.extraDanglingEdges,
      ]
      const pointerEdges = allEdges
        .map(e => ({ source: addr(e.fromFieldAddress), target: addr(e.toAddress) }))
        .sort((a, b) =>
          a.source.localeCompare(b.source) || a.target.localeCompare(b.target),
        )
      const pausedAt = context.currentNode
        ? { line: context.currentNode.startPosition.row + 1, text: context.currentNode.text.slice(0, 80) }
        : null
      return {
        endianness: context.endianness,
        pausedAt,
        allocations: allocs,
        liveBytes,
        pointerEdges,
      }
    },
  }
  ;(window as unknown as { __mipsViz: unknown }).__mipsViz = {
    templates: mipsTemplateNames,
    isRunning: () => running.value,
    isActive: () => !jsspimAdapter.state.halted,
    snapshot() {
      // eslint-disable-next-line ts/no-unused-expressions
      jsspimAdapter.version.value
      const hex = (v: number) => `0x${(v >>> 0).toString(16).padStart(8, '0')}`
      const registers: Record<string, string> = {}
      for (const name of jsspimAdapter.state.registerNames)
        registers[name] = hex(jsspimAdapter.query.readRegister(name))
      // Non-zero bytes in the pre-declared .data window (0x10010000 +4KB):
      // captures every user-visible store while ignoring argv/env scatter.
      const data: Record<string, string> = {}
      for (let a = 0x10010000; a < 0x10010000 + 4096; a++) {
        const b = jsspimAdapter.query.readByte(a)
        if (b)
          data[`0x${a.toString(16)}`] = b.toString(16).padStart(2, '0')
      }
      return {
        halted: jsspimAdapter.state.halted,
        pc: hex(jsspimAdapter.query.readRegister('$pc')),
        pausedAtLine: jsspimAdapter.state.currentLocation?.line ?? null,
        stdout: jsspimAdapter.state.stdout,
        registers,
        data,
      }
    },
  }
}

// ---- Template switching ----

watch(selectedCppTemplate, (name) => {
  if (language.value !== 'cpp')
    return
  pause()
  const tmpl = templates[name]
  if (tmpl)
    editorRef.value?.setTemplateCode(tmpl)
})

watch(selectedMipsTemplate, (name) => {
  if (!isMipsLike.value)
    return
  pause()
  const tmpl = mipsTemplates[name]
  if (tmpl)
    editorRef.value?.setTemplateCode(tmpl)
})

watch(language, (lang) => {
  pause()
  // Cross-language state that doesn't auto-reset: foreign-code zone (only
  // SPIM uses it), highlights, selection, and the trap-handler anchor.
  editorRef.value?.clearHighlight()
  editorRef.value?.hideForeignCodeZone()
  clearSelection()
  executionError.value = null
  lastUserLine = 0
  const tmpl = templateSourceFor(lang, selectedTemplateName.value)
  if (tmpl)
    editorRef.value?.setTemplateCode(tmpl)
})

const editedWhileActive = shallowRef(false)
watch(code, () => editedWhileActive.value = isActive.value)

// ---- Template picker dropdown ----

const templatePickerOpen = shallowRef(false)
const templatePickerRef = useTemplateRef<HTMLElement>('template-picker')
onClickOutside(templatePickerRef, () => templatePickerOpen.value = false)

function selectTemplate(name: string) {
  selectedTemplateName.value = name
  templatePickerOpen.value = false
}

/** Display grouping for the cpp template picker. Names not listed fall
 *  into 'Other'. MIPS templates stay a flat list (only a handful). */
const CPP_TEMPLATE_CATEGORIES: ReadonlyArray<{ title: string, match: (name: string) => boolean }> = [
  { title: 'Linked lists', match: n => n.startsWith('singly-') || n.startsWith('doubly-') },
  { title: 'Trees', match: n => n.startsWith('bst-') || n.startsWith('tree-') || n === 'avl-rotations' || n === 'btree' },
  { title: 'Arrays & sorting', match: n => n === 'array-sum' || n === 'bubble-sort' },
]

/** Sections rendered in the template picker dropdown. cpp gets one section
 *  per category (declared order, names sorted alphabetically within), plus
 *  a trailing 'Other' for anything unmatched. MIPS renders as a single
 *  headerless section since it's only a handful of templates. */
const templateSections = computed<Array<{ title: string | null, names: string[] }>>(() => {
  if (isMipsLike.value)
    return [{ title: null, names: mipsTemplateNames }]

  const remaining = new Set(cppTemplateNames)
  const sections: Array<{ title: string | null, names: string[] }> = []
  for (const { title, match } of CPP_TEMPLATE_CATEGORIES) {
    const names = cppTemplateNames.filter(name => match(name)).sort()
    for (const name of names)
      remaining.delete(name)
    if (names.length > 0)
      sections.push({ title, names })
  }
  const other = [...remaining].sort()
  if (other.length > 0)
    sections.push({ title: 'Other', names: other })
  return sections
})

// ---- Template twin (cross-level jump) ----

/** Templates existing at two abstraction levels. Key: `${lang}:${name}`. */
const TEMPLATE_TWINS: Record<string, { lang: AppLanguage, name: string }> = {
  'cpp:array-sum': { lang: 'mips', name: 'array-sum' },
  'mips:array-sum': { lang: 'cpp', name: 'array-sum' },
}
const templateTwin = computed(() => TEMPLATE_TWINS[`${language.value}:${selectedTemplateName.value}`])

/** Jump to the same algorithm at the other abstraction level. Set the
 *  target language's template selection FIRST so the language watcher
 *  loads the twin's source when it fires. */
function gotoTwin() {
  const twin = templateTwin.value
  if (!twin)
    return
  if (twin.lang === 'mips')
    selectedMipsTemplate.value = twin.name
  else
    selectedCppTemplate.value = twin.name
  language.value = twin.lang
}

// ---- Info modal ----

const infoOpen = shallowRef(false)

// ---- Share ----

const playingShareAnimation = shallowRef(false)
const clipboardIcon = '%3Csvg xmlns=\'http://www.w3.org/2000/svg\' width=\'1em\' height=\'1em\' viewBox=\'0 0 24 24\'%3E%3Cg fill=\'none\' stroke=\'currentColor\' stroke-linecap=\'round\' stroke-linejoin=\'round\' stroke-width=\'2\'%3E%3Cpath stroke-dasharray=\'72\' stroke-dashoffset=\'72\' d=\'M12 3h7v18h-14v-18h7Z\'%3E%3Canimate fill=\'freeze\' attributeName=\'stroke-dashoffset\' dur=\'0.6s\' values=\'72;0\'/%3E%3C/path%3E%3Cpath stroke-dasharray=\'12\' stroke-dashoffset=\'12\' stroke-width=\'1\' d=\'M14.5 3.5v3h-5v-3\'%3E%3Canimate fill=\'freeze\' attributeName=\'stroke-dashoffset\' begin=\'0.7s\' dur=\'0.2s\' values=\'12;0\'/%3E%3C/path%3E%3Cpath stroke-dasharray=\'10\' stroke-dashoffset=\'10\' d=\'M9 13l2 2l4 -4\'%3E%3Canimate fill=\'freeze\' attributeName=\'stroke-dashoffset\' begin=\'0.9s\' dur=\'0.2s\' values=\'10;0\'/%3E%3C/path%3E%3C/g%3E%3C/svg%3E'
const clipBoardIconUrl = shallowRef(`url("data:image/svg+xml,${clipboardIcon}")`)
const { copy } = useClipboard()
const { start: startShareAnimationTimeout } = useTimeoutFn(
  () => playingShareAnimation.value = false,
  2000,
  { immediate: false },
)

function saveToUrl() {
  const savedCode = compressToEncodedURIComponent(code.value)
  const url = new URL(window.location.href)
  url.searchParams.set('code', savedCode)
  window.history.replaceState(null, '', url)
  copy(window.location.href)
  playingShareAnimation.value = true
  clipBoardIconUrl.value = `url("data:image/svg+xml,%3C!-- ${Date.now()} --%3E${clipboardIcon}")`
  startShareAnimationTimeout()
}

// ---- Actions ----

function clearSelection() {
  selectedAddress.value = null
  selectedByteAddress.value = null
}

/** Handle a click on an allocation cell in AllocationMap (toggle selection). */
function onMemoryMapSelectCell(addr: number) {
  const alloc = activeAdapter.value.query.findAllocation(addr)
  if (!alloc || alloc.dead) {
    clearSelection()
    return
  }
  selectedByteAddress.value = null
  selectedAddress.value = selectedAddress.value === addr ? null : addr
}

/** Handle a click on a raw byte cell in ByteMap. Any byte is selectable —
 *  bytes outside an allocation (e.g. MIPS sw target with no type yet, or
 *  uninitialized bytes a user wants to inspect) still have details (address,
 *  raw value, written/uninitialized status), so opening the detail panel
 *  for them is honest. Re-clicking the selected byte deselects it. */
function onMemoryMapSelectByteCell(addr: number) {
  if (selectedByteAddress.value === addr) {
    clearSelection()
    return
  }
  const alloc = activeAdapter.value.query.findAllocation(addr)
  selectedByteAddress.value = addr
  selectedAddress.value = (alloc && !alloc.dead) ? alloc.base : null
}

function handleReset() {
  editorRef.value?.clearHighlight()
  editorRef.value?.hideForeignCodeZone()
  pause()
  activeReset()
  editorRef.value?.resetTracking()
  clearSelection()
  executionError.value = null
  previousSnapshot.value = null
  terminalVisible.value = false
  lastUserLine = 0
}

function handleRun() {
  if (!activeIsActive() || editedWhileActive.value) {
    editedWhileActive.value = false
    activeAdapter.value.init()
  }
  executionError.value = null
  clearSelection()
  resume()
}

function handlePause() {
  pause()
}

function runStep() {
  try {
    // Only the cpp arena is snapshot-diffed; MIPS change tracking rides the
    // adapter's write-event stream (see changedAddresses).
    if (language.value === 'cpp')
      previousSnapshot.value = snapshotSpace(context.memory.space)
    // Drive execution through the adapter so its event log (recentEvents) is
    // populated for downstream consumers (e.g. useStepHighlights). The
    // adapter wraps the underlying composable's step, so legacy state stays
    // in sync; we just gain the event emission.
    const result = activeAdapter.value.step()
    if (result.done || result.hitBreakpoint)
      pause()
  }
  catch (e) {
    const err = e as Error
    console.error(err, context.currentNode)
    executionError.value = {
      message: err.message || 'Runtime error',
      line: context.currentNode ? context.currentNode.startPosition.row + 1 : undefined,
    }
    if (context.currentNode)
      editorRef.value?.highlightError(context.currentNode, err.message || 'Error')
    pause()
  }
}

function handleStep() {
  executionError.value = null
  clearSelection()
  if (!activeIsActive() || editedWhileActive.value) {
    editedWhileActive.value = false
    activeAdapter.value.init()
  }
  runStep()
}

const speedLabel = computed(() => {
  const ms = speedMs.value
  if (ms <= 100)
    return 'fastest'
  if (ms <= 300)
    return 'fast'
  if (ms <= 600)
    return 'med'
  if (ms <= 1000)
    return 'slow'
  return 'slowest'
})

// ---- Mobile layout ----

const isMobile = useMediaQuery('(max-width: 767px)')
const mobileTab = shallowRef<'code' | 'viz'>('code')

/** The active editor slot for Teleport. Falls back to the desktop slot
 *  when the mobile one isn't ready (between v-if mount cycles), so
 *  Teleport always has a valid target during transitions and never
 *  bounces back to its declared position. Both slots come from the
 *  layouts via defineExpose — no DOM IDs are shared across components. */
const editorTarget = computed<HTMLElement | null>(() => {
  if (isMobile.value && mobileLayoutRef.value?.editorSlot)
    return mobileLayoutRef.value.editorSlot
  return desktopLayoutRef.value?.editorSlot ?? null
})
</script>

<template>
  <div class="h-full flex flex-col">
    <!-- Controls toolbar (always visible) -->
    <div class="flex items-center justify-between gap-2 px-2 py-1.5">
      <!-- Left: template picker + info -->
      <div class="flex items-center gap-2">
        <!-- Template dropdown -->
        <div ref="template-picker" data-testid="template-picker" class="relative">
          <button
            class="flex items-center gap-1.5 rounded-lg bg-gray-100 px-2.5 py-1 text-xs font-medium transition-all dark:bg-white/5"
            :class="templatePickerOpen ? 'text-vitesse' : 'text-gray-600 dark:text-gray-400'"
            @click.stop="templatePickerOpen = !templatePickerOpen"
          >
            <div class="i-carbon-code text-[0.85em]" />
            {{ selectedTemplateName }}
            <div class="i-carbon-chevron-down text-[0.7em] transition-transform" :class="templatePickerOpen && 'rotate-180'" />
          </button>
          <Transition
            enter-active-class="transition-all duration-150 ease-out"
            enter-from-class="opacity-0 -translate-y-1 scale-95"
            leave-active-class="transition-all duration-100 ease-in"
            leave-to-class="opacity-0 -translate-y-1 scale-95"
          >
            <div
              v-if="templatePickerOpen"
              class="absolute left-0 top-full z-20 mt-1 max-h-80 min-w-40 overflow-y-auto border border-gray-200 rounded-lg bg-white py-1 shadow-lg dark:border-gray-700 dark:bg-gray-800"
            >
              <template v-for="section in templateSections" :key="section.title ?? '__flat__'">
                <div
                  v-if="section.title"
                  class="px-3 pt-2 text-[10px] text-gray-500 tracking-wide uppercase dark:text-gray-400"
                >
                  {{ section.title }}
                </div>
                <button
                  v-for="name in section.names"
                  :key="name"
                  :data-testid="`template-${name}`"
                  class="w-full flex items-center gap-2 px-3 py-1.5 text-left text-xs transition-colors"
                  :class="selectedTemplateName === name
                    ? 'text-vitesse bg-vitesse/5'
                    : 'text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-gray-700/50'"
                  @click="selectTemplate(name)"
                >
                  <div
                    class="h-1.5 w-1.5 rounded-full"
                    :class="selectedTemplateName === name ? 'bg-vitesse' : 'bg-transparent'"
                  />
                  {{ name }}
                </button>
              </template>
            </div>
          </Transition>
        </div>
        <button
          class="flex items-center justify-center rounded-lg bg-gray-100 p-1 text-gray-500 transition-colors dark:bg-white/5 hover:text-vitesse"
          title="How to use"
          @click="infoOpen = true"
        >
          <div class="i-carbon-information h-3.5 w-3.5" />
        </button>
        <LanguageSwitcher v-model="language" />
        <button
          v-if="templateTwin"
          data-testid="btn-template-twin"
          class="flex items-center gap-1 rounded-lg bg-gray-100 px-2 py-1 text-xs text-gray-600 font-medium transition-colors dark:bg-white/5 dark:text-gray-400 hover:text-vitesse"
          :title="templateTwin.lang === 'mips'
            ? 'Same algorithm at the register level (MIPS)'
            : 'Same algorithm at the abstract-machine level (C++)'"
          @click="gotoTwin()"
        >
          <div class="i-carbon-arrows-horizontal h-3 w-3" />
          {{ templateTwin.lang === 'mips' ? 'registers' : 'C++' }}
        </button>
      </div>

      <!-- Right: playback controls -->
      <div class="flex items-center gap-2">
        <!-- Speed slider (hidden on mobile to save space) -->
        <div class="hidden items-center gap-1.5 sm:flex">
          <span class="text-[10px] text-gray-500 font-mono uppercase">{{ speedLabel }}</span>
          <input
            :value="1550 - speedMs"
            type="range"
            min="50"
            max="1500"
            step="50"
            class="w-16"
            title="Simulation speed"
            @input="speedMs = 1550 - Number(($event.target as HTMLInputElement).value)"
          >
        </div>

        <!-- Playback buttons -->
        <div class="toolbar-group">
          <button data-testid="btn-reset" class="icon-btn" title="Reset" @click="handleReset()">
            <div class="i-carbon-reset" />
          </button>
          <button v-if="running" data-testid="btn-pause" class="icon-btn" title="Pause" @click="handlePause()">
            <div class="i-carbon-pause-filled text-vitesse" />
          </button>
          <button v-else data-testid="btn-run" class="icon-btn" title="Run" @click="handleRun()">
            <div class="i-carbon-play-filled" />
          </button>
          <button data-testid="btn-step" :data-step="context.memoryVersion" :data-ready="!!tree" class="icon-btn" title="Step" @click="handleStep()">
            <div class="i-carbon-skip-forward-filled" />
          </button>
        </div>

        <button
          class="icon-btn"
          :style="playingShareAnimation && { '--un-icon': clipBoardIconUrl }"
          title="Copy share link"
          @click="playingShareAnimation || saveToUrl()"
        >
          <div class="i-carbon-share" />
        </button>
      </div>
    </div>

    <!-- MonacoEditor renders once at the top level (inside a hidden
         wrapper) and uses Vue's <Teleport> to project its DOM into
         whichever layout's editorSlot is currently active. The layouts
         expose their slots via defineExpose; nothing is coupled by ID. -->
    <MobileLayout
      v-if="isMobile"
      ref="mobile-layout"
      v-model:mobile-tab="mobileTab"
      :show-detail="(selectedByteAddress !== null || selectedAddress !== null) && !running"
    >
      <template #error-toast>
        <ErrorToast :error="executionError" @close="executionError = null" />
      </template>
      <template #memory-map>
        <MemoryMap
          :changed-addresses="changedAddresses"
          :selected-address="selectedAddress"
          :selected-byte-address="selectedByteAddress"
          :statement-lhs-addresses="lhsAddresses"
          :statement-rhs-addresses="rhsAddresses"
          :force-byte-view="isMipsLike"
          @select-cell="onMemoryMapSelectCell($event)"
          @select-byte-cell="onMemoryMapSelectByteCell($event)"
        />
      </template>
      <template #data-structure-view>
        <DisassemblyView v-if="isMipsLike" />
        <DataStructureView
          v-else
          :selected-address="selectedAddress"
          :statement-lhs-addresses="lhsAddresses"
          :statement-rhs-addresses="rhsAddresses"
          @select-node="selectedAddress = $event"
        />
      </template>
      <template #detail-panel>
        <DetailPanel
          :selected-address="selectedAddress"
          :selected-alloc="selectedAlloc"
          :selected-type="selectedType"
          :selected-byte-detail="selectedByteDetail"
          :selected-raw-byte="selectedRawByte"
          :changed-addresses="changedAddresses"
          @navigate="selectedAddress = $event"
          @close="clearSelection()"
        />
      </template>
    </MobileLayout>

    <DesktopLayout
      ref="desktop-layout"
      :class="isMobile && 'hidden!'"
      :terminal-visible="terminalVisible"
      :show-detail="(selectedByteAddress !== null || selectedAddress !== null) && !running"
    >
      <template #terminal>
        <Terminal @close="terminalVisible = false" />
      </template>
      <template #error-toast>
        <ErrorToast :error="executionError" @close="executionError = null" />
      </template>
      <template #memory-map>
        <MemoryMap
          :changed-addresses="changedAddresses"
          :selected-address="selectedAddress"
          :selected-byte-address="selectedByteAddress"
          :statement-lhs-addresses="lhsAddresses"
          :statement-rhs-addresses="rhsAddresses"
          :force-byte-view="isMipsLike"
          @select-cell="onMemoryMapSelectCell($event)"
          @select-byte-cell="onMemoryMapSelectByteCell($event)"
        />
      </template>
      <template #data-structure-view>
        <DisassemblyView v-if="isMipsLike" />
        <DataStructureView
          v-else
          :selected-address="selectedAddress"
          :statement-lhs-addresses="lhsAddresses"
          :statement-rhs-addresses="rhsAddresses"
          @select-node="selectedAddress = $event"
        />
      </template>
      <template #detail-panel>
        <DetailPanel
          :selected-address="selectedAddress"
          :selected-alloc="selectedAlloc"
          :selected-type="selectedType"
          :selected-byte-detail="selectedByteDetail"
          :selected-raw-byte="selectedRawByte"
          :changed-addresses="changedAddresses"
          @navigate="selectedAddress = $event"
          @close="clearSelection()"
        />
      </template>
    </DesktopLayout>

    <!-- Hidden host for the Teleport's declared position. When no layout
         slot is yet available (e.g. on the first render before refs are
         set), the editor renders here instead of becoming a stray
         flex-child of the page. -->
    <div class="hidden">
      <MonacoEditor ref="editor-ref" v-model:code="code" :target="editorTarget" :lang="isMipsLike ? 'mips' : 'cpp'" />
    </div>
  </div>

  <InfoModal v-model:open="infoOpen" />
</template>
