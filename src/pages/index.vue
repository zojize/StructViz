<script setup lang="ts">
import type { Language as AppLanguage } from '~/components/LanguageSwitcher.vue'
import type { AdapterHandle } from '~/composables/adapters/types'
import type { MemoryDiff, MemorySnapshot } from '~/composables/useMemoryDiff'
import { useHead } from '@unhead/vue'
import { onClickOutside, useClipboard, useIntervalFn, useLocalStorage, useMediaQuery, useTimeoutFn } from '@vueuse/core'
import { compressToEncodedURIComponent, decompressFromEncodedURIComponent } from 'lz-string'
import { Pane, Splitpanes } from 'splitpanes'
import { computed, markRaw, nextTick, onMounted, readonly, shallowRef, useTemplateRef, watch } from 'vue'
import { Language, Parser } from 'web-tree-sitter'
import DataStructureView from '~/components/DataStructureView.vue'
import FieldTable from '~/components/FieldTable.vue'
import InfoModal from '~/components/InfoModal.vue'
import LanguageSwitcher from '~/components/LanguageSwitcher.vue'
import MemoryMap from '~/components/MemoryMap/MemoryMap.vue'
import Terminal from '~/components/Terminal.vue'
import { useCppAdapter } from '~/composables/adapters/cpp'
import { useJsSpimAdapter } from '~/composables/adapters/jsspim'
import { useMipsSubsetAdapter } from '~/composables/adapters/mips-subset'
import { provideAdapterRegistry } from '~/composables/adapters/registry'
import { layoutToType } from '~/composables/interpreter/layout'
import { useMipsInterpreter } from '~/composables/mips'
import { useCppInterpreter } from '~/composables/useCppInterpreter'
import { provideHoverHighlight } from '~/composables/useHoverHighlight'
import { provideInterpreterContext } from '~/composables/useInterpreterContext'
import { snapshotSpace, useMemoryDiff } from '~/composables/useMemoryDiff'
import { useMonacoEditor } from '~/composables/useMonacoEditor'
import { usePointerGraph } from '~/composables/usePointerGraph'
import { useStatementAddresses } from '~/composables/useStatementAddresses'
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

/** Both MIPS variants share the same `.s` template pool. */
const isMipsLike = computed(() => language.value === 'mips' || language.value === 'mips-spim')
const visibleTemplateNames = computed(() => isMipsLike.value ? mipsTemplateNames : cppTemplateNames)
const selectedTemplateName = computed({
  get: () => isMipsLike.value ? selectedMipsTemplate.value : selectedCppTemplate.value,
  set: (v) => {
    if (isMipsLike.value)
      selectedMipsTemplate.value = v
    else selectedCppTemplate.value = v
  },
})

function templateSourceFor(lang: AppLanguage, name: string): string {
  if (lang === 'mips' || lang === 'mips-spim')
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

// ---- Monaco editor (composable) ----

const monacoContainer = useTemplateRef('monaco-container')
const {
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
} = useMonacoEditor({
  container: monacoContainer,
  code,
})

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
  if (!parser.value)
    return undefined
  const result = parser.value.parse(completeCode.value)
  return result ? markRaw(result) : undefined
})

// ---- Interpreter ----

const cppInterp = useCppInterpreter(tree)
const { setEndianness: cppSetEndianness, context, isActive } = cppInterp

const mips = useMipsInterpreter(code)

function active() {
  return language.value === 'mips' ? mips : cppInterp
}

function setEndianness(e: 'le' | 'be') {
  if (language.value === 'mips')
    mips.memory.setEndianness(e)
  else if (language.value === 'cpp')
    cppSetEndianness(e)
  // mips-spim: SPIM is fixed little-endian; no-op.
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
const mipsAdapter = useMipsSubsetAdapter(mips)
const jsspimAdapter = useJsSpimAdapter(code)
function pickAdapter(lang: AppLanguage): AdapterHandle {
  if (lang === 'mips')
    return mipsAdapter
  if (lang === 'mips-spim')
    return jsspimAdapter
  return cppAdapter
}
const activeAdapter = shallowRef<AdapterHandle>(pickAdapter(language.value))
watch(language, (lang) => {
  activeAdapter.value = pickAdapter(lang)
})
provideAdapterRegistry(activeAdapter)

/** True when the active language has live execution (not halted / pre-init).
 *  For cpp/mips-subset this falls through to the underlying composable's
 *  isActive ref; for mips-spim there's no composable, so we read adapter
 *  state directly. */
function activeIsActive(): boolean {
  if (language.value === 'mips-spim')
    return !jsspimAdapter.state.halted
  return active().isActive.value
}

/** Header PC for the byte-view register column. mips-subset stores PC as an
 *  instruction index in `ctx.pc`; mips-spim exposes it as a real $pc
 *  register. cpp has no PC concept. */
const headerPc = computed<number | undefined>(() => {
  void activeAdapter.value.version.value
  if (language.value === 'mips')
    return mips.context.pc
  if (language.value === 'mips-spim') {
    try {
      return jsspimAdapter.query.readRegister('$pc') >>> 0
    }
    catch {
      return undefined
    }
  }
  return undefined
})

/** Reset execution state. Routed through the adapter for mips-spim where
 *  there's no underlying composable to call. */
function activeReset(): void {
  if (language.value === 'mips-spim')
    jsspimAdapter.reset()
  else
    active().reset()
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
  () => (language.value === 'mips' ? mips.memory : context.memory).space,
  previousSnapshot,
) satisfies { value: MemoryDiff }
const changedAddresses = computed<ReadonlySet<number>>(() => {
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
  return {
    address: addr,
    byte: q.readByte(addr) ?? 0,
    isWritten: q.isByteWritten(addr),
  }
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
provideHoverHighlight()

const executionError = shallowRef<{ message: string, line?: number } | null>(null)

// ---- Current line highlighting ----

watch(() => context.currentNode, (node) => {
  if (!node || !isActive.value)
    return
  highlightCurrentNode(node)
})

// MIPS line highlight (no tree-sitter — just the raw source line from the executor).
watch(() => mips.context.currentLine, (line) => {
  if (language.value !== 'mips' || !line || !mips.isActive.value)
    return
  highlightCurrentLine(line)
})

// JsSpim line highlight — and foreign-code zone widget when execution
// leaves user code (kernel exception handler, startup trap handler).
//
// `currentLocation.line` from the adapter is parsed from `; LINE:` source
// annotations in the disassembly. For user-typed lines it's a valid input.s
// line; for SPIM's bundled trap handler it points past input.s's end; for
// kernel handler addresses there's no annotation at all so it's null.
const lastUserLine = shallowRef(1)
watch(
  () => language.value === 'mips-spim'
    ? [activeAdapter.value.state.currentLocation?.line, activeAdapter.value.version.value] as const
    : undefined,
  (val) => {
    if (!val || language.value !== 'mips-spim')
      return
    const [line] = val
    const userLineCount = code.value.split('\n').length
    const inForeignCode = line == null || line > userLineCount
    if (!inForeignCode && line) {
      lastUserLine.value = line
      highlightCurrentLine(line)
      hideForeignCodeZone()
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
      hideForeignCodeZone()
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
    showForeignCodeZone(lastUserLine.value, html)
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
watch(running, r => setReadOnly(r))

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
    isActive: () => mips.isActive.value,
    snapshot() {
      // eslint-disable-next-line ts/no-unused-expressions
      mips.context.memoryVersion // read for reactive stability
      const names = mips.memory.space.registerNames ?? []
      const registers: Record<string, string> = {}
      for (const name of names) {
        const v = mips.memory.readRegister(name)
        registers[name] = `0x${(v >>> 0).toString(16).padStart(8, '0')}`
      }
      // Hex dump of bytes 0..highest_nonzero, space-separated. Captures
      // every sw destination so memory-touching templates leave a visible
      // diff, while templates that never store stay an empty string.
      const buf = mips.memory.space.buffer
      let highest = -1
      for (let i = buf.length - 1; i >= 0; i--) {
        if (buf[i] !== 0) {
          highest = i
          break
        }
      }
      const memoryBytes: string[] = []
      for (let i = 0; i <= highest; i++)
        memoryBytes.push(buf[i].toString(16).padStart(2, '0'))
      return {
        halted: mips.context.halted,
        pc: mips.context.pc,
        pausedAtLine: mips.context.currentLine ?? null,
        stdout: mips.context.stdout,
        registers,
        memory: memoryBytes.join(' '),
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
    setTemplateCode(tmpl)
})

watch(selectedMipsTemplate, (name) => {
  // Both MIPS variants (subset + spim) share this template list.
  if (!isMipsLike.value)
    return
  pause()
  const tmpl = mipsTemplates[name]
  if (tmpl)
    setTemplateCode(tmpl)
})

watch(language, (lang) => {
  pause()
  const tmpl = templateSourceFor(lang, selectedTemplateName.value)
  if (tmpl)
    setTemplateCode(tmpl)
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
  clearHighlight()
  hideForeignCodeZone()
  pause()
  activeReset()
  resetTracking()
  clearSelection()
  executionError.value = null
  previousSnapshot.value = null
  terminalVisible.value = false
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
    previousSnapshot.value = snapshotSpace((language.value === 'mips' ? mips.memory : context.memory).space)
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
      highlightError(context.currentNode, err.message || 'Error')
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

// Move Monaco between desktop and mobile editor slots
function reparentMonaco() {
  const el = monacoContainer.value
  if (!el)
    return
  const mobileSlot = document.getElementById('mobile-editor-slot')
  const desktopSlot = document.getElementById('desktop-editor-slot')
  const mobileCodeTab = document.getElementById('mobile-code-tab')
  if (isMobile.value && mobileSlot && mobileCodeTab) {
    // Move slot into code tab and show it, then move Monaco into it
    mobileCodeTab.insertBefore(mobileSlot, mobileCodeTab.firstChild)
    mobileSlot.className = 'min-h-0 flex flex-1 flex-col'
    if (el.parentElement !== mobileSlot)
      mobileSlot.appendChild(el)
  }
  else if (desktopSlot) {
    // Hide mobile slot, move Monaco back to desktop
    if (mobileSlot)
      mobileSlot.className = 'hidden'
    if (el.parentElement !== desktopSlot)
      desktopSlot.appendChild(el)
  }
}
watch(isMobile, reparentMonaco, { flush: 'post' })
onMounted(() => nextTick(reparentMonaco))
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
              <button
                v-for="name in visibleTemplateNames"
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

    <!-- Mobile tab toggle -->
    <div v-if="isMobile" class="flex border-b border-gray-200 dark:border-gray-800">
      <button
        class="flex-1 py-1.5 text-center text-xs font-medium transition-colors"
        :class="mobileTab === 'code'
          ? 'text-vitesse border-b-2 border-vitesse'
          : 'text-gray-500 dark:text-gray-400'"
        @click="mobileTab = 'code'"
      >
        <div class="i-carbon-code mr-1 inline-block align-middle text-[0.85em]" />
        Code
      </button>
      <button
        class="flex-1 py-1.5 text-center text-xs font-medium transition-colors"
        :class="mobileTab === 'viz'
          ? 'text-vitesse border-b-2 border-vitesse'
          : 'text-gray-500 dark:text-gray-400'"
        @click="mobileTab = 'viz'"
      >
        <div class="i-carbon-data-vis-1 mr-1 inline-block align-middle text-[0.85em]" />
        Visualize
      </button>
    </div>

    <!-- Desktop: Splitpanes layout (hidden on mobile via CSS) -->
    <Splitpanes class="min-h-0 flex-1" :class="isMobile && 'hidden!'">
      <!-- Left: Editor + integrated terminal. Terminal pane only renders
           after the program produces output or errors out — keeps the
           editor area uncluttered for cpp programs that never print. -->
      <Pane :size="50" :min-size="20" class="flex flex-col">
        <Splitpanes horizontal class="min-h-0 flex-1">
          <Pane :size="terminalVisible ? 70 : 100" :min-size="20">
            <div id="desktop-editor-slot" class="h-full flex flex-col">
              <div ref="monaco-container" class="min-h-0 flex-1" />
            </div>
          </Pane>
          <Pane v-if="terminalVisible" :size="30" :min-size="10">
            <Terminal @close="terminalVisible = false" />
          </Pane>
        </Splitpanes>

        <!-- Error toast -->
        <Transition
          enter-active-class="transition-all duration-250 ease-out"
          enter-from-class="translate-y-full opacity-0"
          leave-active-class="transition-all duration-200 ease-in"
          leave-to-class="translate-y-full opacity-0"
        >
          <div
            v-if="executionError"
            class="mx-2 mb-2 flex items-start gap-2 border border-accent-rose/20 rounded-lg bg-accent-rose/10 px-3 py-2"
          >
            <div class="i-carbon-warning-alt mt-0.5 shrink-0 text-accent-rose" />
            <div class="min-w-0 flex-1">
              <p class="text-xs text-accent-rose font-medium">
                {{ executionError.message }}
              </p>
              <p v-if="executionError.line" class="mt-0.5 text-[10px] text-accent-rose/60 font-mono">
                line {{ executionError.line }}
              </p>
            </div>
            <button class="shrink-0 text-accent-rose/60 hover:text-accent-rose" @click="executionError = null">
              <div class="i-carbon-close text-xs" />
            </button>
          </div>
        </Transition>
      </Pane>

      <!-- Right: Visualization -->
      <Pane :size="50" :min-size="20" class="h-full" data-testid="viz-panel">
        <Splitpanes horizontal class="h-full">
          <!-- Memory map: byte view's region columns come from the
               adapter's state.memoryRegions, so the same component works
               for cpp / mips-subset / mips-spim. -->
          <Pane :size="50" :min-size="15">
            <div class="h-full overflow-hidden panel-border">
              <MemoryMap
                :changed-addresses="changedAddresses"
                :selected-address="selectedAddress"
                :selected-byte-address="selectedByteAddress"
                :statement-lhs-addresses="lhsAddresses"
                :statement-rhs-addresses="rhsAddresses"
                :pc="headerPc"
                :force-byte-view="isMipsLike"
                @select-cell="onMemoryMapSelectCell($event)"
                @select-byte-cell="onMemoryMapSelectByteCell($event)"
                @hover-variable="highlightVariable($event, context.currentNode)"
              />
            </div>
          </Pane>
          <!-- Data structure + detail -->
          <Pane :size="50" :min-size="15">
            <Splitpanes class="h-full">
              <Pane :min-size="30">
                <div class="h-full overflow-hidden panel-border">
                  <!-- DS view stays mounted for both languages. Empty for
                       MIPS today; future "interpret as" feature will paint
                       interpreted byte-range overlays here. -->
                  <DataStructureView
                    :selected-address="selectedAddress"
                    :statement-lhs-addresses="lhsAddresses"
                    :statement-rhs-addresses="rhsAddresses"
                    @select-node="selectedAddress = $event"
                    @hover-variable="highlightVariable($event, context.currentNode)"
                  />
                </div>
              </Pane>
              <Pane v-if="(selectedByteAddress !== null || selectedAddress !== null) && !running" :size="35" :min-size="15" class="overflow-auto p-2">
                <div class="mb-1.5 flex items-center justify-between">
                  <span class="text-[10px] text-gray-500 tracking-wide uppercase">Detail</span>
                  <button
                    data-testid="detail-close"
                    class="i-mdi-close h-4 w-4 cursor-pointer text-gray-400 hover:text-gray-600 dark:hover:text-gray-300"
                    title="Close"
                    @click="clearSelection()"
                  />
                </div>
                <FieldTable
                  v-if="selectedAlloc && selectedType"
                  :address="selectedAddress!"
                  :type="selectedType!"
                  :changed-addresses="changedAddresses"
                  :byte-detail="selectedByteDetail"
                  @navigate="selectedAddress = $event"
                />
                <dl v-else-if="selectedRawByte" class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs text-gray-700 font-mono dark:text-gray-300">
                  <dt class="text-gray-500 dark:text-gray-400">
                    Address
                  </dt>
                  <dd>0x{{ selectedRawByte.address.toString(16).padStart(4, '0') }}</dd>
                  <dt class="text-gray-500 dark:text-gray-400">
                    Hex
                  </dt>
                  <dd>0x{{ selectedRawByte.byte.toString(16).padStart(2, '0') }}</dd>
                  <dt class="text-gray-500 dark:text-gray-400">
                    Dec
                  </dt>
                  <dd>{{ selectedRawByte.byte }}</dd>
                  <dt class="text-gray-500 dark:text-gray-400">
                    Bin
                  </dt>
                  <dd>{{ selectedRawByte.byte.toString(2).padStart(8, '0') }}</dd>
                  <dt class="text-gray-500 dark:text-gray-400">
                    Status
                  </dt>
                  <dd>{{ selectedRawByte.isWritten ? 'written' : 'uninitialized' }}</dd>
                </dl>
              </Pane>
            </Splitpanes>
          </Pane>
        </Splitpanes>
      </Pane>
    </Splitpanes>

    <!-- Mobile editor slot (always in DOM for reparenting) -->
    <div id="mobile-editor-slot" class="hidden" />

    <!-- Mobile: tabbed layout -->
    <div v-if="isMobile" class="min-h-0 flex flex-1 flex-col overflow-hidden">
      <!-- Code tab -->
      <div v-show="mobileTab === 'code'" id="mobile-code-tab" class="min-h-0 flex flex-1 flex-col">
        <!-- Error toast -->
        <Transition
          enter-active-class="transition-all duration-250 ease-out"
          enter-from-class="translate-y-full opacity-0"
          leave-active-class="transition-all duration-200 ease-in"
          leave-to-class="translate-y-full opacity-0"
        >
          <div
            v-if="executionError"
            class="mx-2 mb-2 flex items-start gap-2 border border-accent-rose/20 rounded-lg bg-accent-rose/10 px-3 py-2"
          >
            <div class="i-carbon-warning-alt mt-0.5 shrink-0 text-accent-rose" />
            <div class="min-w-0 flex-1">
              <p class="text-xs text-accent-rose font-medium">
                {{ executionError.message }}
              </p>
              <p v-if="executionError.line" class="mt-0.5 text-[10px] text-accent-rose/60 font-mono">
                line {{ executionError.line }}
              </p>
            </div>
            <button class="shrink-0 text-accent-rose/60 hover:text-accent-rose" @click="executionError = null">
              <div class="i-carbon-close text-xs" />
            </button>
          </div>
        </Transition>
      </div>

      <!-- Viz tab -->
      <div v-show="mobileTab === 'viz'" class="min-h-0 flex flex-1 flex-col overflow-hidden" data-testid="mobile-viz-panel">
        <!-- Memory map: shared across cpp / mips-subset / mips-spim via the
             adapter contract. -->
        <div class="h-1/2 overflow-hidden panel-border">
          <MemoryMap
            :changed-addresses="changedAddresses"
            :selected-address="selectedAddress"
            :statement-lhs-addresses="lhsAddresses"
            :statement-rhs-addresses="rhsAddresses"
            :pc="headerPc"
            :force-byte-view="isMipsLike"
            @select-cell="onMemoryMapSelectCell($event)"
            @select-byte-cell="onMemoryMapSelectByteCell($event)"
            @hover-variable="highlightVariable($event, context.currentNode)"
          />
        </div>
        <!-- Data structure view (cpp) or register panel (mips) -->
        <div class="min-h-0 flex-1 overflow-hidden panel-border">
          <DataStructureView
            :selected-address="selectedAddress"
            :statement-lhs-addresses="lhsAddresses"
            :statement-rhs-addresses="rhsAddresses"
            @select-node="selectedAddress = $event"
            @hover-variable="highlightVariable($event, context.currentNode)"
          />
        </div>
        <!-- Detail panel (bottom sheet on mobile) -->
        <Transition
          enter-active-class="transition-all duration-200 ease-out"
          enter-from-class="translate-y-full"
          leave-active-class="transition-all duration-150 ease-in"
          leave-to-class="translate-y-full"
        >
          <div v-if="(selectedByteAddress !== null || selectedAddress !== null) && !running" class="max-h-1/3 overflow-auto border-t border-gray-200 bg-white p-2 dark:border-gray-800 dark:bg-gray-900">
            <div class="mb-1.5 flex items-center justify-between">
              <span class="text-[10px] text-gray-500 tracking-wide uppercase">Detail</span>
              <button
                data-testid="detail-close"
                class="i-mdi-close h-4 w-4 cursor-pointer text-gray-400 hover:text-gray-600 dark:hover:text-gray-300"
                title="Close"
                @click="clearSelection()"
              />
            </div>
            <FieldTable
              v-if="selectedAlloc && selectedType"
              :address="selectedAddress!"
              :type="selectedType!"
              :changed-addresses="changedAddresses"
              :byte-detail="selectedByteDetail"
              @navigate="selectedAddress = $event"
            />
            <dl v-else-if="selectedRawByte" class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs font-mono">
              <dt class="text-gray-500 dark:text-gray-400">
                Address
              </dt>
              <dd>0x{{ selectedRawByte.address.toString(16).padStart(4, '0') }}</dd>
              <dt class="text-gray-500 dark:text-gray-400">
                Hex
              </dt>
              <dd>0x{{ selectedRawByte.byte.toString(16).padStart(2, '0') }}</dd>
              <dt class="text-gray-500 dark:text-gray-400">
                Dec
              </dt>
              <dd>{{ selectedRawByte.byte }}</dd>
              <dt class="text-gray-500 dark:text-gray-400">
                Bin
              </dt>
              <dd>{{ selectedRawByte.byte.toString(2).padStart(8, '0') }}</dd>
              <dt class="text-gray-500 dark:text-gray-400">
                Status
              </dt>
              <dd>{{ selectedRawByte.isWritten ? 'written' : 'uninitialized' }}</dd>
            </dl>
          </div>
        </Transition>
      </div>
    </div>
  </div>

  <InfoModal v-model:open="infoOpen" />
</template>
