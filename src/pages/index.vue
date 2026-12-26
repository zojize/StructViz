<script setup lang="ts">
import type { Loc } from '~/language-support/contract/values'
import { useHead } from '@unhead/vue'
import { useClipboard, useEventListener, useIntervalFn, useLocalStorage, useMediaQuery, useTimeoutFn } from '@vueuse/core'
import { computed, shallowRef, useTemplateRef, watch } from 'vue'
import DataStructureView from '~/components/DataStructureView.vue'
import DesktopLayout from '~/components/DesktopLayout.vue'
import DetailPanel from '~/components/DetailPanel.vue'
import DisassemblyView from '~/components/DisassemblyView.vue'
import ErrorToast from '~/components/ErrorToast.vue'
import ExecutionTimeline from '~/components/ExecutionTimeline.vue'
import InfoModal from '~/components/InfoModal.vue'
import LanguageSwitcher from '~/components/LanguageSwitcher.vue'
import MemoryMap from '~/components/MemoryMap/MemoryMap.vue'
import MobileLayout from '~/components/MobileLayout.vue'
import MonacoEditor from '~/components/MonacoEditor.vue'
import PlaybackControls from '~/components/PlaybackControls.vue'
import ProgramPicker from '~/components/ProgramPicker.vue'
import ScopeLayersView from '~/components/ScopeLayers/ScopeLayersView.vue'
import ScopeObjectView from '~/components/StoreView/ScopeObjectView.vue'
import Terminal from '~/components/Terminal.vue'
import { useEditorHighlightBridge } from '~/composables/useEditorHighlightBridge'
import { provideHoverHighlight } from '~/composables/useHoverHighlight'
import { provideObjectInspection } from '~/composables/useObjectInspection'
import { languages } from '~/language-support/catalog'
import { byteLoc } from '~/language-support/contract/values'
import { effectBytes } from '~/language-support/effects'
import { provideAdapterRegistry } from '~/language-support/injection'
import { useLanguageSession } from '~/language-support/useLanguageSession'
import { useProgramDrafts } from '~/language-support/useProgramDrafts'
import 'splitpanes/dist/splitpanes.css'

useHead({
  title: 'StructViz',
  meta: [{ name: 'description', content: 'Step through C++, JavaScript and MIPS programs to explore scopes, objects, memory and registers.' }],
})

const {
  language,
  definition,
  code,
  documentKey,
  program,
  select,
  hasDraft,
  hasShared,
  share,
  invalidLink,
  restoreHistory,
  saveError,
} = useProgramDrafts(languages)
useEventListener('popstate', restoreHistory)

const editorRef = useTemplateRef<InstanceType<typeof MonacoEditor>>('editor-ref')
const desktopLayoutRef = useTemplateRef<InstanceType<typeof DesktopLayout>>('desktop-layout')
const mobileLayoutRef = useTemplateRef<InstanceType<typeof MobileLayout>>('mobile-layout')

// ---- Speed control ----

const speedMs = useLocalStorage('sim-speed', 200)
const { resume, pause, isActive: running } = useIntervalFn(handleStep, speedMs, { immediate: false, immediateCallback: true })
watch(running, r => editorRef.value?.setReadOnly(r))

// Sessions own parsing, runtime construction, readiness, and cleanup.
const languageSession = useLanguageSession(definition, code, () => running.value)
const { adapter: activeAdapter, status: sessionStatus, canStepBack, seeking, pendingStep } = languageSession
provideAdapterRegistry(activeAdapter)
const hasScopes = computed(() => !!activeAdapter.value.values?.scopes)
const hasScopeLayers = computed(() => !!activeAdapter.value.values?.scopeStack)
const scopeRunId = shallowRef(0)
const scopeView = useLocalStorage<'layers' | 'inspector'>('scope-view', 'layers')
const showScopeLayers = computed(() => hasScopeLayers.value && scopeView.value !== 'inspector')
const hasMemory = computed(() => activeAdapter.value.memory !== null)
const isActive = computed(() => !activeAdapter.value.state.halted)

// The alert owns errors. Opening an output pane for the same message
// would shrink the editor just as it reveals the failed expression.
const terminalVisible = shallowRef(false)
watch(() => activeAdapter.value.state.stdout, (output) => {
  terminalVisible.value = Boolean(output)
})

const changedAddresses = computed(() => {
  const effects = activeAdapter.value.lastStep.value
  return effectBytes([...effects.writes, ...effects.changes])
})
const lhsAddresses = computed(() => effectBytes(activeAdapter.value.source?.statement().writes ?? []))
const rhsAddresses = computed(() => effectBytes(activeAdapter.value.source?.statement().reads ?? []))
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
const inspection = provideObjectInspection(activeAdapter, hover)
watch(scopeView, () => inspection.clear())

useEditorHighlightBridge({ hover, adapter: activeAdapter, editorRef, location: computed(() => hasScopes.value ? inspection.activeLoc.value : hover.loc.value) })
const executionError = shallowRef<{ message: string, line?: number } | null>(invalidLink
  ? { message: 'This share link is invalid or uses an unsupported language. Your current code has been kept.' }
  : null)

// Source inspection supplies ranges and context labels; the editor renders them.
watch(() => [activeAdapter.value.version.value, activeAdapter.value.source?.current()] as const, ([, source]) => {
  if (activeAdapter.value.state.error)
    return
  if (source?.availability === 'user' && source.range) {
    if (!activeAdapter.value.state.halted || source.highlightWhenHalted)
      editorRef.value?.highlightCurrentRange(source.range, source.functionLine, source.accesses)
    else
      editorRef.value?.clearHighlight()
    editorRef.value?.hideForeignCodeZone()
    return
  }
  editorRef.value?.clearHighlight()
  const pc = activeAdapter.value.state.pc
  const entries = source?.availability === 'foreign' && pc != null
    ? activeAdapter.value.disassembly?.window(pc, 3, 3)
    : undefined
  if (!entries?.length || pc == null) {
    editorRef.value?.hideForeignCodeZone()
    return
  }
  const lines = entries.map((entry) => {
    const cls = entry.address === pc ? 'foreign-code-zone-line current' : 'foreign-code-zone-line'
    return `<div class="${cls}">${escapeHtml(entry.text)}</div>`
  }).join('')
  const html = `<div class="foreign-code-zone-header">${escapeHtml(source?.label ?? 'external code')} · pc=0x${pc.toString(16).padStart(8, '0')}</div>${lines}`
  editorRef.value?.showForeignCodeZone(source?.anchorLine ?? 0, html)
})

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, c => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    '\'': '&#39;',
  }[c]!))
}

watch(() => activeAdapter.value.state.error, (err, previous) => {
  if (!err) {
    if (previous)
      executionError.value = null
    return
  }
  executionError.value = { message: err.message, line: err.at?.line }
  const range = activeAdapter.value.source?.errorRange(err.at)
  editorRef.value?.clearHighlight()
  if (range)
    editorRef.value?.highlightError(range, err.message)
  pause()
})
watch(languageSession.error, (message) => {
  if (message) {
    executionError.value = { message }
    pause()
  }
})

const editedWhileActive = shallowRef(false)
watch([program, code], ([next], [previous]) => {
  clearExecution()
  // Equal source text can still belong to two independent programs.
  if (next !== previous) {
    pause()
    if (next.definition === previous.definition)
      activeAdapter.value.reset()
  }
  editedWhileActive.value = next === previous && isActive.value
})

// ---- Info modal ----

const infoOpen = shallowRef(false)

// ---- Share ----

const playingShareAnimation = shallowRef(false)
watch([code, program], () => playingShareAnimation.value = false)
const clipboardIcon = '%3Csvg xmlns=\'http://www.w3.org/2000/svg\' width=\'1em\' height=\'1em\' viewBox=\'0 0 24 24\'%3E%3Cg fill=\'none\' stroke=\'currentColor\' stroke-linecap=\'round\' stroke-linejoin=\'round\' stroke-width=\'2\'%3E%3Cpath stroke-dasharray=\'72\' stroke-dashoffset=\'72\' d=\'M12 3h7v18h-14v-18h7Z\'%3E%3Canimate fill=\'freeze\' attributeName=\'stroke-dashoffset\' dur=\'0.6s\' values=\'72;0\'/%3E%3C/path%3E%3Cpath stroke-dasharray=\'12\' stroke-dashoffset=\'12\' stroke-width=\'1\' d=\'M14.5 3.5v3h-5v-3\'%3E%3Canimate fill=\'freeze\' attributeName=\'stroke-dashoffset\' begin=\'0.7s\' dur=\'0.2s\' values=\'12;0\'/%3E%3C/path%3E%3Cpath stroke-dasharray=\'10\' stroke-dashoffset=\'10\' d=\'M9 13l2 2l4 -4\'%3E%3Canimate fill=\'freeze\' attributeName=\'stroke-dashoffset\' begin=\'0.9s\' dur=\'0.2s\' values=\'10;0\'/%3E%3C/path%3E%3C/g%3E%3C/svg%3E'
const clipBoardIconUrl = shallowRef(`url("data:image/svg+xml,${clipboardIcon}")`)
const { copy } = useClipboard()
const { start: startShareAnimationTimeout } = useTimeoutFn(
  () => playingShareAnimation.value = false,
  2000,
  { immediate: false },
)

function saveToUrl() {
  copy(share())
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

function clearExecution() {
  scopeRunId.value++
  inspection.clear()
  editorRef.value?.clearHighlight()
  editorRef.value?.hideForeignCodeZone()
  editorRef.value?.highlightVariableRanges([])
  languageSession.cancelPending()
  editorRef.value?.resetTracking()
  clearSelection()
  executionError.value = null
  terminalVisible.value = false
}

function handleReset() {
  pause()
  clearExecution()
  activeAdapter.value.reset()
  editedWhileActive.value = false
}

function initializeIfNeeded() {
  if (!isActive.value || editedWhileActive.value) {
    editedWhileActive.value = false
    scopeRunId.value++
    inspection.clear()
    activeAdapter.value.init()
  }
}

function handleRun() {
  languageSession.cancelPending()
  void languageSession.whenReady(() => {
    executionError.value = null
    clearSelection()
    initializeIfNeeded()
    if (!activeAdapter.value.state.error)
      resume()
  })
}

function handlePause() {
  languageSession.cancelPending()
  pause()
}

function handleSeek(step?: number) {
  pause()
  clearSelection()
  return step === undefined ? languageSession.stepBack() : languageSession.seek(step)
}

function handleStep() {
  void languageSession.whenReady(() => {
    executionError.value = null
    clearSelection()
    initializeIfNeeded()
    if (activeAdapter.value.state.error)
      return
    const result = activeAdapter.value.step()
    if (result.done || result.hitBreakpoint)
      pause()
  })
}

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
    <div class="app-controls flex items-center justify-between gap-2 px-2 py-1.5">
      <!-- Left: template picker + info -->
      <div class="control-selection flex items-center gap-2">
        <ProgramPicker
          :templates="definition.templates"
          :source="program.source"
          :has-draft="hasDraft"
          :has-shared="hasShared"
          @select="select"
        />
        <button
          class="flex items-center justify-center rounded-lg bg-gray-100 p-1 text-gray-500 transition-colors dark:bg-white/5 hover:text-vitesse"
          title="How to use"
          aria-label="How to use"
          @click="infoOpen = true"
        >
          <div class="i-carbon-information h-3.5 w-3.5" />
        </button>
        <LanguageSwitcher v-model="language" :languages="languages" />
      </div>
      <div v-if="hasScopeLayers" class="toolbar-group" role="group" aria-label="Store representation">
        <button class="rounded px-2 py-1 text-[10px]" :class="showScopeLayers ? 'bg-vitesse/15 text-vitesse' : 'text-gray-400'" :aria-pressed="showScopeLayers" @click="scopeView = 'layers'">
          Scope layers
        </button>
        <button class="rounded px-2 py-1 text-[10px]" :class="!showScopeLayers ? 'bg-vitesse/15 text-vitesse' : 'text-gray-400'" :aria-pressed="!showScopeLayers" @click="scopeView = 'inspector'">
          Inspector
        </button>
      </div>

      <!-- Right: playback controls -->
      <div class="control-playback flex items-center gap-2">
        <PlaybackControls
          v-model:speed-ms="speedMs"
          :running="running"
          :can-step-back="canStepBack"
          :seeking="seeking"
          :position="activeAdapter.history?.position ?? activeAdapter.version.value"
          :status="sessionStatus"
          @reset="handleReset"
          @step-back="handleSeek()"
          @run="handleRun"
          @pause="handlePause"
          @step="handleStep"
        />

        <ExecutionTimeline
          v-if="activeAdapter.history"
          :history="activeAdapter.history"
          :ready="sessionStatus === 'ready'"
          :pending-step="pendingStep"
          @pause="handlePause"
          @seek="handleSeek"
        />

        <button
          class="icon-btn"
          :style="playingShareAnimation && { '--un-icon': clipBoardIconUrl }"
          title="Copy share link"
          aria-label="Copy share link"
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
      :terminal-visible="terminalVisible"
      :has-inspector="!showScopeLayers && (hasMemory || hasScopes)"
      :show-detail="(selectedByteLoc !== null || selectedLoc !== null) && !running"
    >
      <template #terminal>
        <Terminal @close="terminalVisible = false" />
      </template>
      <template #error-toast>
        <ErrorToast :error="saveError" @close="saveError = null" />
        <ErrorToast :error="executionError" @close="executionError = null" />
      </template>
      <template #memory-map>
        <ScopeObjectView v-if="hasScopes" />
        <MemoryMap
          v-else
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
        <ScopeLayersView v-if="showScopeLayers" :key="scopeRunId" />
        <DisassemblyView v-else-if="activeAdapter.disassembly" />
        <DataStructureView
          v-else
          :selected-loc="selectedLoc"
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
      v-else
      ref="desktop-layout"
      :class="isMobile && 'hidden!'"
      :terminal-visible="terminalVisible"
      :has-inspector="!showScopeLayers && (hasMemory || hasScopes)"
      :show-detail="(selectedByteLoc !== null || selectedLoc !== null) && !running"
    >
      <template #terminal>
        <Terminal @close="terminalVisible = false" />
      </template>
      <template #error-toast>
        <ErrorToast :error="saveError" @close="saveError = null" />
        <ErrorToast :error="executionError" @close="executionError = null" />
      </template>
      <template #memory-map>
        <ScopeObjectView v-if="hasScopes" />
        <MemoryMap
          v-else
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
        <ScopeLayersView v-if="showScopeLayers" :key="scopeRunId" />
        <DisassemblyView v-else-if="activeAdapter.disassembly" />
        <DataStructureView
          v-else
          :selected-loc="selectedLoc"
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
      <MonacoEditor ref="editor-ref" v-model:code="code" :document-key="documentKey" :target="editorTarget" :lang="definition.editor.language" />
    </div>
  </div>

  <InfoModal v-model:open="infoOpen" :has-history="!!activeAdapter.history" />
</template>

<style scoped>
.app-controls {
  flex: none;
  flex-wrap: wrap;
}
.control-selection,
.control-playback {
  min-width: 0;
  max-width: 100%;
}
.control-playback {
  flex: 1 1 30rem;
  justify-content: flex-end;
  margin-left: auto;
}
.execution-timeline {
  flex: 1 1 11rem;
  min-width: 0;
  max-width: 22rem;
}
@media (width < 512px) {
  .control-playback {
    display: contents;
  }
  .control-playback :deep(.toolbar-group) {
    margin-left: auto;
  }
  .execution-timeline {
    flex-basis: calc(100% - 52px);
    max-width: none;
  }
}
@media (width < 364px) and (pointer: coarse) {
  .app-controls > .toolbar-group {
    flex: 1 1 0;
  }
  .app-controls > .toolbar-group button {
    flex: 1;
    padding-inline: 2px;
  }
}
.app-controls :deep(button),
.app-controls :deep(select) {
  min-height: 24px;
  min-width: 24px;
}
@media (pointer: coarse) {
  .control-playback {
    flex-basis: 34rem;
  }
  .app-controls :deep(button),
  .app-controls :deep(select) {
    min-height: 44px;
    min-width: 44px;
  }
}
</style>
