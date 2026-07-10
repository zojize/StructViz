<script setup lang="ts">
import type { Node as SyntaxNode } from 'web-tree-sitter'
import type { Language as AppLanguage } from '~/components/LanguageSwitcher.vue'
import type { AdapterHandle } from '~/composables/adapters/types'
import type { Loc } from '~/composables/adapters/values'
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
import { provideCppInternals } from '~/composables/adapters/cppInternals'
import { useJsAdapter } from '~/composables/adapters/js'
import { useJsSpimAdapter } from '~/composables/adapters/jsspim'
import { provideAdapterRegistry } from '~/composables/adapters/registry'
import { byteLoc } from '~/composables/adapters/values'
import { useCppInterpreter } from '~/composables/useCppInterpreter'
import { useEditorHighlightBridge } from '~/composables/useEditorHighlightBridge'
import { provideHoverHighlight } from '~/composables/useHoverHighlight'
import { snapshotSpace, useMemoryDiff } from '~/composables/useMemoryDiff'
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

const jsTemplates = Object.fromEntries(Object.entries(
  import.meta.glob('~/templates/javascript/*.js', { eager: true, import: 'default', query: '?raw' }),
).map(([path, code]) => [path.match(/([^/]+)\.js$/)![1], code] as [string, string]))
const jsTemplateNames = Object.keys(jsTemplates)
const selectedJsTemplate = useLocalStorage('selected-js-template', 'linked-list')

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
  get: () => {
    if (language.value === 'javascript')
      return selectedJsTemplate.value
    return isMipsLike.value ? selectedMipsTemplate.value : selectedCppTemplate.value
  },
  set: (v) => {
    if (language.value === 'javascript')
      selectedJsTemplate.value = v
    else if (isMipsLike.value)
      selectedMipsTemplate.value = v
    else selectedCppTemplate.value = v
  },
})

function templateSourceFor(lang: AppLanguage, name: string): string {
  if (lang === 'mips')
    return mipsTemplates[name] ?? ''
  if (lang === 'javascript')
    return jsTemplates[name] ?? ''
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
// JS grammar loads alongside cpp — Task 4 (B3) wires the resulting tree into
// an interpreter; today `jsTree` (below) only proves the grammar parses user
// code (feeds the step button's data-ready, mirroring what `tree` already
// does for cpp).
const jsParser = shallowRef<Parser>(undefined!)
const jsLanguage = shallowRef<Language>()

// web-tree-sitter's `Parser.init()` bootstraps ONE shared WASM runtime; two
// unconditional calls race two initializations over the same module globals
// (last writer wins). Init once, then load each grammar on its OWN independent
// `.then` chain — each grammar gets its own Parser instance AND its own failure
// domain, so a JS-grammar fetch failure can never reject the cpp chain (or vice
// versa). `tree` / `jsTree` gate on their own ref below, so whichever grammar
// loads first lights up its language without waiting on the other.
const parserInit = Parser.init()
parserInit
  .then(() => Language.load('tree-sitter-cpp.wasm'))
  .then((cppLang) => {
    const cppP = new Parser()
    cppP.setLanguage(cppLang)
    cpp.value = cppLang
    parser.value = cppP
  })
  .catch(err => console.error('Failed to load the C++ grammar', err))
parserInit
  .then(() => Language.load('tree-sitter-javascript.wasm'))
  .then((jsLang) => {
    const jsP = new Parser()
    jsP.setLanguage(jsLang)
    jsLanguage.value = jsLang
    jsParser.value = jsP
  })
  .catch(err => console.error('Failed to load the JavaScript grammar', err))

const tree = computed(() => {
  // Tree-sitter is a cpp-only concern; MIPS has no syntax tree (SPIM drives
  // line highlighting from disassembly annotations instead).
  if (language.value !== 'cpp' || !parser.value)
    return undefined
  const result = parser.value.parse(code.value)
  return result ? markRaw(result) : undefined
})

const jsTree = computed(() => {
  // Parse only when javascript is active — mirrors `tree`'s cpp-only gate
  // above so switching languages never runs the wrong grammar over the
  // wrong source.
  if (language.value !== 'javascript' || !jsParser.value)
    return undefined
  const result = jsParser.value.parse(code.value)
  return result ? markRaw(result) : undefined
})

// ---- Interpreter ----

const cppInterp = useCppInterpreter(tree)
const { context, isActive } = cppInterp

// Endianness moved onto the cpp adapter's memory lens (adapter.memory
// .setEndianness); cppInternals is now just the transitional context seam.
provideCppInternals({ context })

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
// The JavaScript object-graph producer (Task 6/B5): wraps the jsInterp
// teaching-subset interpreter and implements the `values` lens only (the DS
// view / FieldTable / pointer arrows). It parses off `jsTree` (the reactive
// JS parse tree) and watches `code` for staleness. This replaces the halted
// stub — the DS view now lights up for JavaScript.
const jsAdapter = useJsAdapter(code, jsTree)
function pickAdapter(lang: AppLanguage): AdapterHandle {
  if (lang === 'mips')
    return jsspimAdapter
  if (lang === 'javascript')
    return jsAdapter
  return cppAdapter
}
const activeAdapter = shallowRef<AdapterHandle>(pickAdapter(language.value))
watch(language, (lang) => {
  activeAdapter.value = pickAdapter(lang)
})
provideAdapterRegistry(activeAdapter)

/** Whether the active producer has a byte view (memory lens). The JS
 *  object-graph producer has none, so the layouts don't mount the memory-map
 *  pane for it — the DS view takes the full column, and the zero-region ByteMap
 *  (which triggered a Splitpanes "could not resize" warning) never mounts. */
const hasMemory = computed(() => activeAdapter.value.memory !== null)

/** True when the active language has live execution (not halted / pre-init).
 *  SPIM and the JS stub have no underlying composable, so we read adapter
 *  state directly; cpp falls through to the interpreter's isActive ref. */
function activeIsActive(): boolean {
  if (language.value === 'mips')
    return !jsspimAdapter.state.halted
  if (language.value === 'javascript')
    return !jsAdapter.state.halted
  return cppInterp.isActive.value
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
  // `language === 'mips'` here selects a change-tracking STRATEGY, not a viz
  // feature: SPIM writes ride the adapter's event stream, while the cpp arena
  // is tracked by the snapshot diff below. This stays keyed on language until
  // the cpp adapter also emits byte write events (then both paths converge).
  if (language.value === 'mips') {
    // eslint-disable-next-line ts/no-unused-expressions
    activeAdapter.value.version.value
    return lastStepWrittenBytes(activeAdapter.value.recentEvents.value)
  }
  if (language.value === 'javascript') {
    // JavaScript is an object-graph producer with NO byte view (memory lens is
    // null), so there are no byte addresses to flash. Field-level change
    // highlights would ride the adapter's write events, but no view consumes
    // field writes yet (useStepHighlights covers register/byte only) — so the
    // honest changed-set for JS is empty. `readonly()` mirrors the cpp branch
    // below (both hand back an immutable set; the MIPS branch's is already so).
    return readonly(new Set<number>())
  }
  const set = new Set<number>()
  for (const { start, end } of memoryDiff.value.changedRanges) {
    for (let i = start; i < end; i++)
      set.add(i)
  }
  return readonly(set)
})
const { lhsAddresses, rhsAddresses } = useStatementAddresses(context, isActive)
/**
 * Host selection is Loc-keyed (design §4 / step-5 T7). `selectedLoc` is the
 * selected allocation/object ROOT: byte producers store `byteLoc(base)`, the
 * JS object-graph producer stores the card's synthetic `#id`/`f<id>:<name>`
 * Loc. `selectedByteLoc` is the byte-precise ByteMap click (byte producers
 * only — JS has no byte grid, so it is never set there). The two numeric
 * computeds derive the addresses the byte-view internals (MemoryMap ring,
 * pinned arrow, raw-byte detail) still speak; they are null for an addressless
 * (JS) selection — which is exactly why a JS card click now resolves through
 * `selectedLoc` (`values.at(Loc)`) instead of an address that was always null.
 */
const selectedLoc = shallowRef<Loc | null>(null)
const selectedByteLoc = shallowRef<Loc | null>(null)
/** Numeric selection views for byte-view-internal geometry (null for JS). */
const selectedAddress = computed(() => selectedLoc.value?.address ?? null)
/** Byte address selected via a click in the ByteMap view (null for AllocationMap / JS). */
const selectedByteAddress = computed(() => selectedByteLoc.value?.address ?? null)
/** Byte-level detail for the selected byte address, computed for FieldTable. */
const selectedByteDetail = computed(() => {
  const addr = selectedByteAddress.value
  if (addr === null)
    return null
  // values.at + memory.readByte both self-tap the adapter version.
  const leaf = activeAdapter.value.values?.at(addr)
  if (!leaf)
    return null
  return {
    address: addr,
    byte: activeAdapter.value.memory?.readByte(addr) ?? 0,
    path: leaf.path,
    typeLabel: leaf.typeLabel,
    isPadding: leaf.kind === 'padding',
    // symbols self-taps the adapter version — no separate tap needed here.
    symbol: activeAdapter.value.symbols?.nameAt(addr) ?? null,
  }
})
/**
 * Raw byte info for any selected byte — includes the cases where there's no
 * live allocation backing it (MIPS sw target, dead-allocation byte, or
 * uninitialized byte the user clicked to inspect). Always non-null when a
 * byte is selected; the detail pane uses it as the fallback when there's no
 * typed FieldTable to render. memory.readByte/isByteWritten self-tap the
 * adapter version — no separate tap needed here.
 */
const selectedRawByte = computed(() => {
  const addr = selectedByteAddress.value
  if (addr === null)
    return null
  const memory = activeAdapter.value.memory
  // Word value: register machines only (MIPS) — the cpp arena has its own
  // typed FieldTable path for multi-byte values. Little-endian assembly from
  // 4 individual byte reads; null if any byte in the word is unreadable
  // (out of the mapped address space).
  let word: { base: number, hex: string, int: number } | null = null
  if (activeAdapter.value.registers !== null) {
    const base = (addr & ~3) >>> 0
    let v = 0
    let ok = true
    for (let i = 0; i < 4; i++) {
      const b = memory?.readByte(base + i) ?? null
      if (b === null) {
        ok = false
        break
      }
      v |= b << (i * 8)
    }
    if (ok)
      word = { base, hex: `0x${(v >>> 0).toString(16).padStart(8, '0')}`, int: v | 0 }
  }
  return {
    address: addr,
    byte: memory?.readByte(addr) ?? 0,
    isWritten: memory?.isByteWritten(addr) ?? false,
    word,
    // symbols self-taps the adapter version — no separate tap needed here.
    symbol: activeAdapter.value.symbols?.nameAt(addr) ?? null,
  }
})
/** Root value node for the selected address (its enclosing allocation), or
 *  null when nothing live owns it / the language has no values lens (MIPS).
 *  values.at self-taps the adapter version. */
const selectedNode = computed(() => {
  const loc = selectedLoc.value
  if (loc === null)
    return null
  // Loc overload of at(): resolves for byte producers (byteLoc) AND the
  // addressless JS producer — the whole reason selection migrated off raw
  // addresses (a JS card's at(number) was always null → FieldTable never opened).
  return activeAdapter.value.values?.at(loc)?.root ?? null
})

// Provide the shared hover-highlight store. Descendants (MemoryMap,
// DataStructureView, FieldTable) inject via useHoverHighlight() instead of
// round-tripping hover state through props/emits.
const hover = provideHoverHighlight()

// The JS tree-sitter node at the paused location — reconstructed from the
// reactive parse tree + the adapter's current line/col, NOT leaked from the
// interpreter. Supplies the editor bridge (and error highlight) an AST scope so
// the JS variable highlight uses def-use analysis (which structurally excludes
// string literals) instead of the whole-model regex that matched a variable
// name INSIDE `"…"` strings.
const jsScopeNode = computed<SyntaxNode | undefined>(() => {
  if (language.value !== 'javascript')
    return undefined
  const loc = activeAdapter.value.state.currentLocation
  const t = jsTree.value
  if (!loc || !t)
    return undefined
  return t.rootNode.descendantForPosition({ row: loc.line - 1, column: (loc.column ?? 1) - 1 }) ?? undefined
})

/** The JS node spanning a 1-based source line — used to place the error
 *  red-highlight precisely (an AdapterError carries its line, and at throw time
 *  the paused-node position can lag the failing expression by a statement). */
function jsNodeAtLine(line: number): SyntaxNode | undefined {
  const t = jsTree.value
  if (!t)
    return undefined
  const text = code.value.split('\n')[line - 1] ?? ''
  const firstCol = text.length - text.trimStart().length
  const endCol = Math.max(firstCol + 1, text.length)
  return t.rootNode.descendantForPosition(
    { row: line - 1, column: firstCol },
    { row: line - 1, column: endCol },
  ) ?? undefined
}

// Editor variable-highlighting derives from the hover store: any view that
// sets hover.loc lights up the owning in-scope variable in the code.
// Replaces the old per-view name-string emit chain. The scope node is the
// active language's paused AST node (cpp interpreter node; JS reconstructed).
useEditorHighlightBridge({
  hover,
  scopeNode: () => language.value === 'javascript' ? jsScopeNode.value : context.currentNode,
  adapter: activeAdapter,
  editorRef,
})

const executionError = shallowRef<{ message: string, line?: number } | null>(null)

// ---- Current line highlighting ----

watch(() => context.currentNode, (node) => {
  if (!node || !isActive.value)
    return
  editorRef.value?.highlightCurrentNode(node)
})

// JS current-line highlight. The object-graph producer has no foreign code
// (unlike SPIM's trap handler) and no cpp syntax node in this scope, so drive a
// whole-line highlight off the adapter's currentLocation — the same
// highlightCurrentLine path MIPS uses. Skipped once halted so a runtime error's
// red editor highlight isn't overwritten (and the final line rests like cpp's).
watch(
  () => language.value === 'javascript'
    ? [activeAdapter.value.state.currentLocation?.line, activeAdapter.value.version.value] as const
    : undefined,
  (val) => {
    if (!val || language.value !== 'javascript')
      return
    const [line] = val
    if (line != null && !activeAdapter.value.state.halted)
      editorRef.value?.highlightCurrentLine(line)
  },
)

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
    const registers = activeAdapter.value.registers
    const adapterPc = registers ? registers.read('$pc') >>> 0 : null
    if (adapterPc == null)
      return
    const window = activeAdapter.value.disassembly?.window(adapterPc, 3, 3)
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

// Runtime/parse errors → ErrorToast, not terminal-only. Every producer
// (cpp/jsspim/js) catches internally and reports on `state.error` rather than
// throwing to runStep, so drive the toast + editor red-highlight off the
// adapter's error channel. Fires when an error appears; handleStep/handleRun/
// handleReset/the language switch clear `executionError` before the next action,
// and init() clears `state.error`, so a fresh error re-triggers the watch.
watch(() => activeAdapter.value.state.error, (err) => {
  if (!err)
    return
  executionError.value = { message: err.message, line: err.at?.line }
  // Editor red-highlight at the failing node. JS reconstructs it from the
  // error's own line (the paused-node position can lag the failing expression
  // at throw time); cpp uses its interpreter node. MIPS drives its own
  // line/zone highlight and has no node here, so it draws no squiggle — the
  // toast still shows.
  const node = language.value === 'javascript'
    ? (err.at?.line != null ? jsNodeAtLine(err.at.line) : undefined)
    : context.currentNode
  if (node)
    editorRef.value?.highlightError(node, err.message)
  pause()
})

// ---- E2E snapshot hook (dev only — runtime-gated) ----
// Exposes the canonical "what do the three views show" state for Playwright
// to diff against a per-template golden JSON. `isRunning` reflects the Run
// interval (true while playback is looping), distinct from interpreter
// `isActive` which stays true for the whole session.
if (import.meta.env.DEV) {
  const addr = (n: number) => `0x${n.toString(16).padStart(4, '0')}`
  ;(window as unknown as { __viz: unknown }).__viz = {
    templates: cppTemplateNames,
    isRunning: () => running.value,
    isActive: () => isActive.value,
    snapshot() {
      // Dogfood the values lens: allocations, live bytes, and pointer edges
      // all come off roots()/pointers()/memory.readByte (which self-tap the
      // adapter version). cpp always exposes both lenses.
      // cpp is a byte producer: every Loc is byte-backed, so `?? 0` never
      // fires — it only satisfies totality (no `!` assertions, task A1) and
      // keeps the snapshot output byte-identical.
      const lens = cppAdapter.values!
      const mem = cppAdapter.memory!
      const roots = [...lens.roots()]
        .filter(r => r.loc.address !== 0)
        .sort((a, b) => (a.loc.address ?? 0) - (b.loc.address ?? 0))
      const allocs = roots.map(r => ({
        base: addr(r.loc.address ?? 0),
        size: r.size,
        region: r.scope === 'heap' ? 'heap' : r.scope === 'global' ? 'global' : 'stack',
        layout: r.kind === 'struct'
          ? `struct ${r.typeLabel}`
          : r.kind === 'array'
            ? `array[${r.arity}]`
            : 'scalar',
      }))
      const liveBytes: Record<string, string> = {}
      for (const r of roots) {
        const base = r.loc.address ?? 0
        const bytes: string[] = []
        for (let i = 0; i < r.size; i++)
          bytes.push((mem.readByte(base + i) ?? 0).toString(16).padStart(2, '0'))
        liveBytes[addr(base)] = bytes.join(' ')
      }
      const pointerEdges = lens.pointers()
        .map(e => ({ source: addr(e.from.loc.address ?? 0), target: addr(e.to.address ?? 0) }))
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
      const hex = (v: number) => `0x${(v >>> 0).toString(16).padStart(8, '0')}`
      const regLens = jsspimAdapter.registers!
      const registers: Record<string, string> = {}
      for (const name of regLens.info.map(i => i.name))
        registers[name] = hex(regLens.read(name))
      // Non-zero bytes in the pre-declared .data window (0x10010000 +4KB):
      // captures every user-visible store while ignoring argv/env scatter.
      // memory.readByte self-taps the adapter version — no separate tap
      // needed here.
      const data: Record<string, string> = {}
      const memory = jsspimAdapter.memory
      for (let a = 0x10010000; a < 0x10010000 + 4096; a++) {
        const b = memory?.readByte(a)
        if (b)
          data[`0x${a.toString(16)}`] = b.toString(16).padStart(2, '0')
      }
      return {
        halted: jsspimAdapter.state.halted,
        pc: hex(regLens.read('$pc')),
        pausedAtLine: jsspimAdapter.state.currentLocation?.line ?? null,
        stdout: jsspimAdapter.state.stdout,
        registers,
        data,
      }
    },
  }
  ;(window as unknown as { __jsViz: unknown }).__jsViz = {
    templates: jsTemplateNames,
    isRunning: () => running.value,
    isActive: () => !jsAdapter.state.halted,
    snapshot() {
      // The object-graph analogue of __viz: instead of allocations + bytes +
      // edges keyed on hex addresses, roots + edges keyed on the JS producer's
      // synthetic Loc keys (`#id`, `f<frame>:<name>`). Sorted by key (edges by
      // from-then-to) so the golden is stable regardless of enumeration order.
      // roots()/pointers() self-tap the adapter version.
      const lens = jsAdapter.values!
      const roots = [...lens.roots()]
        .map(r => ({ key: r.loc.key, label: r.label, kind: r.kind, display: r.display }))
        .sort((a, b) => a.key.localeCompare(b.key))
      const edges = lens.pointers()
        .map(e => ({ from: e.from.loc.key, to: e.to.key }))
        .sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to))
      // Live heap objects only (scope 'heap') — the count that drops when the
      // GC demo collects its orphaned cycle.
      const heapCount = lens.roots().filter(r => r.scope === 'heap').length
      return {
        halted: jsAdapter.state.halted,
        pausedAtLine: jsAdapter.state.currentLocation?.line ?? null,
        stdout: jsAdapter.state.stdout,
        roots,
        edges,
        heapCount,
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

watch(selectedJsTemplate, (name) => {
  if (language.value !== 'javascript')
    return
  pause()
  const tmpl = jsTemplates[name]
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
  if (language.value === 'javascript')
    return [{ title: null, names: jsTemplateNames }]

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
  selectedLoc.value = null
  selectedByteLoc.value = null
}

/** Handle a click on an allocation cell in AllocationMap (toggle selection). */
function onMemoryMapSelectCell(addr: number) {
  // at() returns null for dead / unallocated / MIPS — nothing to select.
  if (!activeAdapter.value.values?.at(addr)) {
    clearSelection()
    return
  }
  selectedByteLoc.value = null
  selectedLoc.value = selectedLoc.value?.address === addr ? null : byteLoc(addr)
}

/** Handle a click on a raw byte cell in ByteMap. Any byte is selectable —
 *  bytes outside an allocation (e.g. MIPS sw target with no type yet, or
 *  uninitialized bytes a user wants to inspect) still have details (address,
 *  raw value, written/uninitialized status), so opening the detail panel
 *  for them is honest. Re-clicking the selected byte deselects it. */
function onMemoryMapSelectByteCell(addr: number) {
  if (selectedByteLoc.value?.address === addr) {
    clearSelection()
    return
  }
  // Owning allocation root loc (already byteLoc-shaped for byte producers), or
  // null when the byte sits outside any live allocation (MIPS sw target,
  // dead/uninitialized byte).
  const root = activeAdapter.value.values?.at(addr)?.root
  selectedByteLoc.value = byteLoc(addr)
  selectedLoc.value = root?.loc ?? null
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
          <button data-testid="btn-step" :data-step="context.memoryVersion" :data-ready="language === 'javascript' ? !!jsTree : !!tree" class="icon-btn" title="Step" @click="handleStep()">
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
      :has-memory="hasMemory"
      :show-detail="(selectedByteLoc !== null || selectedLoc !== null) && !running"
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
          @select-cell="onMemoryMapSelectCell($event)"
          @select-byte-cell="onMemoryMapSelectByteCell($event)"
        />
      </template>
      <template #data-structure-view>
        <DisassemblyView v-if="activeAdapter.disassembly" />
        <DataStructureView
          v-else
          :selected-loc="selectedLoc"
          :statement-lhs-addresses="lhsAddresses"
          :statement-rhs-addresses="rhsAddresses"
          @select-node="selectedLoc = $event"
        />
      </template>
      <template #detail-panel>
        <DetailPanel
          :selected-node="selectedNode"
          :selected-byte-detail="selectedByteDetail"
          :selected-raw-byte="selectedRawByte"
          :changed-addresses="changedAddresses"
          @navigate="selectedLoc = $event"
          @close="clearSelection()"
        />
      </template>
    </MobileLayout>

    <DesktopLayout
      ref="desktop-layout"
      :class="isMobile && 'hidden!'"
      :terminal-visible="terminalVisible"
      :has-memory="hasMemory"
      :show-detail="(selectedByteLoc !== null || selectedLoc !== null) && !running"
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
          @select-cell="onMemoryMapSelectCell($event)"
          @select-byte-cell="onMemoryMapSelectByteCell($event)"
        />
      </template>
      <template #data-structure-view>
        <DisassemblyView v-if="activeAdapter.disassembly" />
        <DataStructureView
          v-else
          :selected-loc="selectedLoc"
          :statement-lhs-addresses="lhsAddresses"
          :statement-rhs-addresses="rhsAddresses"
          @select-node="selectedLoc = $event"
        />
      </template>
      <template #detail-panel>
        <DetailPanel
          :selected-node="selectedNode"
          :selected-byte-detail="selectedByteDetail"
          :selected-raw-byte="selectedRawByte"
          :changed-addresses="changedAddresses"
          @navigate="selectedLoc = $event"
          @close="clearSelection()"
        />
      </template>
    </DesktopLayout>

    <!-- Hidden host for the Teleport's declared position. When no layout
         slot is yet available (e.g. on the first render before refs are
         set), the editor renders here instead of becoming a stray
         flex-child of the page. -->
    <div class="hidden">
      <MonacoEditor ref="editor-ref" v-model:code="code" :target="editorTarget" :lang="isMipsLike ? 'mips' : language === 'javascript' ? 'javascript' : 'cpp'" />
    </div>
  </div>

  <InfoModal v-model:open="infoOpen" />
</template>
