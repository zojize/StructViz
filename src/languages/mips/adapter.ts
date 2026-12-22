import type { Ref } from 'vue'
import type {
  AdapterError,
  AdapterEvent,
  AdapterHandle,
  AdapterState,
  ErrorEvent,
  HaltEvent,
  MemoryRegionView,
  RefEvent,
  RegisterInfo,
  StdoutEvent,
  StepEvent,
  WriteEvent,
} from '~/language-support/contract/adapter'
import type { StepEffects } from '~/language-support/contract/effects'
import { ref, shallowRef, watch } from 'vue'
import { CONTRACT_VERSION, EVENT_LOG_LIMIT } from '~/language-support/contract/adapter'
import { effectsFromEvents, emptyEffects } from '~/language-support/effects'
import { diffRegisterWrites, diffWindowBytes, filterSpimOutput, parseRegisterOperands } from './helpers'

/**
 * Minimal type surface for the JsSpim Emscripten module — just the methods
 * we actually call. The full Module surface includes Emscripten internals
 * (HEAP*, ccall, _malloc, etc.) we don't need to type.
 */
interface JsSpimModule {
  init: () => void
  step: (stepSize: number, skipBreakpoint: boolean) => -1 | 0 | 1
  addBreakpoint: (address: number) => void
  deleteBreakpoint: (address: number) => void
  getSpecialRegVals: () => Int32Array
  getGeneralRegVals: () => Int32Array
  getFloatRegVals: () => Float32Array
  getDoubleRegVals: () => Float64Array
  getUserData: () => Int32Array
  getKernelData: () => Int32Array
  getStack: () => Int32Array
  getUserText: () => string
  getKernelText: () => string
  // JsSpim's wasm.js exposes FS globally (not on Module). The demo's
  // index.js writes the source like:
  //   const stream = FS.open('input.s', 'w+'); FS.write(...); FS.close(...);
}

interface EmscriptenFS {
  open: (path: string, flags: string) => unknown
  write: (stream: unknown, buf: Uint8Array, offset: number, length: number, position: number) => number
  close: (stream: unknown) => void
}

interface JsSpimSinks {
  print: (text: string) => void
  printErr: (text: string) => void
}

declare global {
  interface Window {
    Module?: unknown
    FS?: EmscriptenFS
  }
}

/**
 * Standard MIPS data segment start (`.data`). Module.getUserData()
 *  returns int32 words mapped to this address onward — note that SPIM's
 *  default layout reserves the first 64KB of this range as a static-data
 *  extension; user-declared `.data` actually lives at USER_DATA_START.
 */
const DATA_SEG_START = 0x10000000
/**
 * Where SPIM places user-declared `.data` by default. `la $s0, arr` for
 *  an `arr: .word ...` declaration resolves to this address (or just
 *  past, depending on packing). The pre-declared `.data` column is
 *  anchored here so the user lands directly on their data instead of
 *  64KB of zeros from the reserved extension.
 */
const USER_DATA_START = 0x10010000
/**
 * Top-of-stack (exclusive). Module.getStack() returns int32 words ending
 *  here; the array's last word lives at STACK_TOP - 4.
 */
const STACK_TOP = 0x80000000

// ---- Auto-allocate-on-touch tuning ----
/**
 * Pre-declared `.data` column size, anchored at USER_DATA_START. Most
 *  user programs fit their statics in 4KB; bytes outside this window
 *  (whether in the static-data extension below USER_DATA_START or far
 *  past 4KB) get auto-detected as separate regions.
 */
const PRE_DECLARED_DATA_SIZE = 4096
/**
 * Granularity for the non-empty scan: only chunks with at least one
 *  non-zero byte at this alignment become candidates.
 */
const CHUNK_SIZE = 16
/**
 * Bytes of context to render before each auto-allocated region's first
 *  non-empty chunk. Gives the user some headroom when scrolling within.
 */
const AUTO_PAD_BEFORE = 1024
/**
 * Two non-empty stretches separated by less than this many empty bytes
 *  collapse into a single region; bigger gaps split. Keeps argv strings
 *  + adjacent env in one region rather than fragmenting. Tuned generous
 *  so SPIM startup scatter (which spans a few KB of mostly-zero between
 *  related allocations) collapses to a small handful of regions, not
 *  dozens.
 */
const AUTO_GAP_MERGE = 8192

/**
 * JsSpim's general-register ordering matches our MIPS_REGISTERS array
 *  ($zero..$ra). The only quirk: index 30 is $fp/$s8 (same physical reg).
 */
const GENERAL_REG_NAMES = [
  '$zero',
  '$at',
  '$v0',
  '$v1',
  '$a0',
  '$a1',
  '$a2',
  '$a3',
  '$t0',
  '$t1',
  '$t2',
  '$t3',
  '$t4',
  '$t5',
  '$t6',
  '$t7',
  '$s0',
  '$s1',
  '$s2',
  '$s3',
  '$s4',
  '$s5',
  '$s6',
  '$s7',
  '$t8',
  '$t9',
  '$k0',
  '$k1',
  '$gp',
  '$sp',
  '$fp',
  '$ra',
] as const

/**
 * Display grouping + tooltip metadata for each general register, in
 *  GENERAL_REG_NAMES order. `$at` must be checked before the `$a`-prefix
 *  test (it isn't an argument register); `$sp` is excluded from the `$s`
 *  saved-register test (it's a `$s`-prefixed name but a special register).
 */
const MIPS_REGISTER_INFO: readonly RegisterInfo[] = GENERAL_REG_NAMES.map((name, number) => {
  const info = (group: RegisterInfo['group'], purpose: string): RegisterInfo => ({ name, number, group, purpose })
  if (name === '$zero')
    return info('special', 'constant 0 (writes ignored)')
  if (name === '$at')
    return info('special', 'assembler temporary')
  if (name === '$v0' || name === '$v1')
    return info('result', 'return value / syscall code')
  if (name.startsWith('$a'))
    return info('args', `argument ${name[2]}`)
  if (name.startsWith('$t'))
    return info('temps', 'temporary (caller-saved)')
  if (name.startsWith('$s') && name !== '$sp')
    return info('saved', 'saved (callee-saved)')
  if (name === '$k0' || name === '$k1')
    return info('special', 'reserved for kernel')
  if (name === '$gp')
    return info('special', 'global pointer')
  if (name === '$sp')
    return info('special', 'stack pointer')
  if (name === '$fp')
    return info('special', 'frame pointer')
  return info('special', 'return address') // $ra
})

let modulePromise: Promise<JsSpimModule> | null = null
let activeSinks: JsSpimSinks = {
  print: () => {},
  printErr: () => {},
}

/**
 * Singleton loader. The Emscripten Module is global by design (wasm.js does
 *  `var Module = typeof Module !== "undefined" ? Module : {};`), so we set up
 *  window.Module once with our config and inject the loader script. Sinks are
 *  swapped via `activeSinks` so re-running with different state still routes
 *  output to the current adapter instance.
 */
function loadJsSpimOnce(): Promise<JsSpimModule> {
  if (modulePromise)
    return modulePromise

  modulePromise = new Promise<JsSpimModule>((resolve, reject) => {
    const base = import.meta.env.BASE_URL
    // Module config picked up by wasm.js when it's loaded.
    window.Module = {
      locateFile: (path: string) => `${base}jsspim/${path}`,
      print: (text: string) => activeSinks.print(text),
      printErr: (text: string) => activeSinks.printErr(text),
      postRun: [
        () => resolve(window.Module as unknown as JsSpimModule),
      ],
    }
    const script = document.createElement('script')
    script.src = `${base}jsspim/wasm.js`
    script.async = true
    script.onerror = () => reject(new Error('Failed to load JsSpim wasm loader'))
    document.head.appendChild(script)
  })

  return modulePromise
}

/**
 * useJsSpimAdapter — wraps JsSpim (Emscripten-built SPIM full simulator) as
 * an AdapterHandle. JsSpim has a full 4GB MIPS address space and richer
 * instruction set than the hand-written subset; in exchange, it has no
 * notion of typed allocations, so the contract's allocation/typed-read
 * surfaces stay empty/unsupported.
 *
 * The wasm loader is global (Emscripten constraint), so this composable is
 * effectively a singleton-per-page.
 */
export function useJsSpimAdapter(source: Ref<string>): AdapterHandle & { prepare: () => Promise<void> } {
  const eventLog = shallowRef<AdapterEvent[]>([])
  const lastStep = shallowRef<StepEffects>(emptyEffects())
  let stepBatch: AdapterEvent[] | null = null
  let nextSeq = 0
  function emit(event: AdapterEvent): void {
    stepBatch?.push(event)
    const next = eventLog.value.length >= EVENT_LOG_LIMIT
      ? eventLog.value.slice(eventLog.value.length - (EVENT_LOG_LIMIT - 1))
      : [...eventLog.value]
    next.push(event)
    eventLog.value = next
  }

  const version = ref(0)
  const moduleRef = shallowRef<JsSpimModule | null>(null)
  let disposed = false
  let generation = 0

  async function prepare(): Promise<void> {
    const module = await loadJsSpimOnce()
    if (!disposed)
      moduleRef.value = module
  }
  const halted = ref(true)
  /**
   * PC → source line map built from the disassembly after init. SPIM emits
   *  `[ADDR] HEX DECODED ; LINE: source_text` lines via getUserText(); we
   *  parse the LINE column to enable Monaco line highlighting on each step.
   *  Lines from the trap handler (lines beyond input.s's length) are kept
   *  but harmlessly point past the editor — Monaco no-ops on out-of-range.
   */
  let pcToLine = new Map<number, number>()
  /**
   * PC → raw disassembly text (`[ADDR] HEX  DECODED ; ...`). Built from
   *  both `getUserText()` (user code + bundled trap handler at low
   *  addresses) and `getKernelText()` (kernel exception handler at
   *  0x80000180+). Used by the foreign-code zone widget.
   */
  let pcToDisasm = new Map<number, string>()
  /**
   * Sorted list of disassembly entries — used to render windows around
   *  a target PC (the entry before/after current PC for context).
   */
  let disasmList: Array<{ pc: number, text: string }> = []
  /**
   * $sp value just after init. Used to gate the stack column: SPIM
   *  pre-populates argv pointers above this address as part of startup,
   *  but the user's code only touches the stack if $sp moves below this
   *  baseline (typical push prologue: `addiu $sp, $sp, -N`). Showing the
   *  region only after that move keeps the column meaningful.
   */
  let initialSp = 0
  /**
   * Copies of the wasm memory views, refreshed once per init/step — all
   *  reads (readByte, isByteWritten, region scan) hit these instead of
   *  crossing the wasm boundary per byte.
   */
  let cachedData = new Int32Array(0)
  let cachedStack = new Int32Array(0)
  /**
   * Exact per-byte runtime write tracking. Seeded at assemble time with
   *  the program's non-zero .data bytes (initialized data counts as
   *  written; untouched zeros show as uninitialized).
   */
  let writtenBytes = new Set<number>()
  /**
   * Memoized memoryRegions scan — the auto-detect walk is O(data size);
   *  cache it per version so repeated renders within a step don't rescan.
   */
  let cachedRegions: MemoryRegionView[] | null = null
  let cachedRegionsVersion = -1
  /**
   * True from init() until the wasm module finishes loading and assembling.
   *  step() must NOT report done:true while loading — that would pause the
   *  host's Run loop on the very first tick, before any code has run.
   */
  const loading = ref(false)
  const stdout = ref('')
  const adapterError = ref<AdapterError | null>(null)
  const pc = ref<number | null>(null)

  /**
   * Noise lines we've already shown this session, keyed by trimmed text —
   *  only lines matching SPIM_NOISE_RE are ever added here (see
   *  filterSpimOutput in jsspim-helpers.ts). SPIM splits exception messages
   *  across stdout and stderr (e.g. "Bad address" via stderr, "Exception 7
   *  ... ignored" via stdout) and fires both on every offending instruction
   *  in a loop, flooding the terminal with thousands of identical lines. We
   *  collapse repeats across both channels — exception-style noise is the
   *  same regardless of which file descriptor SPIM chose. Ordinary program
   *  output is never added here, so a loop that legitimately prints the
   *  same value twice still shows it every time.
   */
  const seenNoise = new Set<string>()

  // Wire global sinks to this instance's reactive state. With a single page
  // load we only ever have one JsSpim adapter live at a time.
  activeSinks = {
    print: (text: string) => {
      if (disposed)
        return
      const filtered = filterSpimOutput(text, seenNoise)
      if (filtered.length === 0)
        return
      const joined = `${filtered.join('\n')}\n`
      stdout.value += joined
      emit({
        seq: nextSeq++,
        at: null,
        kind: 'stdout',
        text: joined,
      } satisfies StdoutEvent)
      version.value++
    },
    printErr: (text: string) => {
      if (disposed)
        return
      const filtered = filterSpimOutput(text, seenNoise)
      if (filtered.length === 0)
        return
      stdout.value += `${filtered.join('\n')}\n`
      version.value++
    },
  }

  // Shared read implementations, wrapped by the capability lenses below with
  // a self-tap per the reactivity rule (design §2.2).
  function readByteImpl(addr: number): number | null {
    // SPIM uses real MIPS layout: data at 0x10000000, stack growing down
    // from 0x80000000. Read from the cached int32 views (refreshed once
    // per step) and pick the right byte (little-endian, SPIM's default).
    if (!moduleRef.value)
      return null
    if (addr >= DATA_SEG_START && addr < DATA_SEG_START + cachedData.length * 4) {
      const wordIdx = (addr - DATA_SEG_START) >> 2
      return (cachedData[wordIdx] >>> ((addr & 3) * 8)) & 0xFF
    }
    const stackBase = STACK_TOP - cachedStack.length * 4
    if (addr >= stackBase && addr < STACK_TOP) {
      const wordIdx = (addr - stackBase) >> 2
      return (cachedStack[wordIdx] >>> ((addr & 3) * 8)) & 0xFF
    }
    return null
  }
  function isByteWrittenImpl(addr: number): boolean {
    // Exact per-byte write status: writtenBytes is seeded from the
    // assembled .data image and grown by the per-step diff in
    // refreshMemoryCache, so a stored zero still reads as "written".
    return writtenBytes.has(addr)
  }
  function readRegisterImpl(name: string): number {
    const m = moduleRef.value
    if (!m)
      return 0
    const idx = GENERAL_REG_NAMES.indexOf(name as typeof GENERAL_REG_NAMES[number])
    if (idx >= 0)
      return m.getGeneralRegVals()[idx]
    if (name === '$pc' || name === 'PC')
      return m.getSpecialRegVals()[0]
    return 0
  }

  function computeMemoryRegions(): MemoryRegionView[] {
    if (cachedRegionsVersion === version.value && cachedRegions)
      return cachedRegions
    const m = moduleRef.value
    if (!m)
      return []
    const regions: MemoryRegionView[] = []

    // Pre-declared .data column anchored at SPIM's user-data start
    // (0x10010000). User-declared `.data` lands here; bytes below this
    // (the static-data extension) and far above (argv strings, env,
    // etc.) are auto-detected separately.
    const preDeclStart = USER_DATA_START - DATA_SEG_START
    const preDeclEnd = preDeclStart + PRE_DECLARED_DATA_SIZE
    regions.push({
      id: 'data',
      base: USER_DATA_START,
      size: PRE_DECLARED_DATA_SIZE,
      label: '.data',
    })

    // Auto-detect non-zero clusters in the rest of the data segment.
    // Scan in CHUNK_SIZE blocks; merge runs of non-empty chunks into a
    // single region; pad each region's start by AUTO_PAD_BEFORE bytes
    // for context. Skip the pre-declared range so it isn't reported
    // twice.
    const data = cachedData
    const wPerChunk = CHUNK_SIZE / 4
    // First non-zero offset of the current run — preserves the original
    // origin label even after the run extends to absorb later clusters.
    let runFirstContent = -1
    let runEnd = -1
    let autoIdx = 0
    function commit() {
      if (runFirstContent < 0)
        return
      const padded = Math.max(0, runFirstContent - AUTO_PAD_BEFORE)
      regions.push({
        id: `data-auto-${autoIdx++}`,
        base: DATA_SEG_START + padded,
        size: runEnd - padded,
        // Label uses the un-padded origin (where the actual content
        // lives) so the user can see where the cluster started even
        // when merged with later clusters.
        label: `.data+${(runFirstContent).toString(16)}`,
        auto: true,
        firstContentAddress: DATA_SEG_START + runFirstContent,
      })
      runFirstContent = runEnd = -1
    }
    for (let off = 0; off + CHUNK_SIZE <= data.length * 4; off += CHUNK_SIZE) {
      // Skip the range covered by the pre-declared .data column.
      if (off >= preDeclStart && off < preDeclEnd) {
        if (runFirstContent >= 0)
          commit()
        continue
      }
      const wOff = off / 4
      let nz = false
      for (let i = 0; i < wPerChunk; i++) {
        if (data[wOff + i] !== 0) {
          nz = true
          break
        }
      }
      if (nz) {
        if (runFirstContent < 0)
          runFirstContent = off
        runEnd = off + CHUNK_SIZE
      }
      else if (runFirstContent >= 0 && off - runEnd > AUTO_GAP_MERGE) {
        commit()
      }
    }
    commit()

    // Stack: window from current $sp (aligned down to 16) up to the
    // top of stack. Region size shifts each step as the program pushes
    // / pops; UI can re-anchor scroll to base on each render.
    // Stack: only declare a region when the user's code has actually
    // moved $sp below its post-init baseline. SPIM populates argv
    // pointers above the initial $sp as part of startup; checking
    // for non-zero stack content alone would surface those for every
    // program. Comparing against the baseline isolates real user
    // pushes.
    const sp = m.getGeneralRegVals()[29]
    if (sp && initialSp && sp < initialSp) {
      const base = sp & ~0xF
      regions.push({
        id: 'stack',
        base,
        size: STACK_TOP - base,
        label: 'stack',
      })
    }

    cachedRegions = regions
    cachedRegionsVersion = version.value
    return regions
  }

  const state: AdapterState = {
    // While loading the wasm module the program isn't executable yet, but we
    // also can't expose halted=true (that would pause Run). Pretend we're
    // active for state.halted purposes; step() returns done:false to let the
    // host's Run interval keep ticking until load completes.
    get halted() { return halted.value && !loading.value },
    get pc() {
      void version.value
      return pc.value
    },
    get currentLocation() {
      void version.value
      const p = pc.value
      if (p === null)
        return null
      const line = pcToLine.get(p)
      return line ? { line } : null
    },
    get stdout() { return stdout.value },
    get error() { return adapterError.value },
  }

  /**
   * Parse a single SPIM disassembly line. Format observed:
   *    `[0x00400020] 0x24080001  addiu $8, $0, 1  ; 5: li $t0, 1`
   *  The `; N:` annotation is the source line in input.s. Returns null if
   *  the line doesn't match (e.g. blank, or trap handler line missing
   *  source mapping).
   */
  function parseDisasmLine(text: string): { pc: number, line: number } | null {
    const m = text.match(/^\[0x([0-9a-f]+)\][^;]*;\s*(\d+):/i)
    if (!m)
      return null
    return { pc: Number.parseInt(m[1], 16), line: Number.parseInt(m[2], 10) }
  }

  function buildPcToLine(m: JsSpimModule): Map<number, number> {
    const map = new Map<number, number>()
    const text = m.getUserText()
    for (const ln of text.split('\n')) {
      const parsed = parseDisasmLine(ln)
      if (parsed)
        map.set(parsed.pc, parsed.line)
    }
    return map
  }

  /**
   * Pull a `[0xADDR]` prefix out of any disassembly line — kernel lines
   *  don't always have a `; LINE:` annotation, so we use a looser regex
   *  than parseDisasmLine. Returns the address as a uint32.
   */
  function parseDisasmAddress(text: string): number | null {
    const m = text.match(/^\[0x([0-9a-f]+)\]/i)
    if (!m)
      return null
    return Number.parseInt(m[1], 16) >>> 0
  }

  function buildDisasmIndex(m: JsSpimModule): {
    map: Map<number, string>
    list: Array<{ pc: number, text: string }>
  } {
    const map = new Map<number, string>()
    const list: Array<{ pc: number, text: string }> = []
    for (const source of [m.getUserText(), m.getKernelText()]) {
      for (const ln of source.split('\n')) {
        const trimmed = ln.replace(/\s+$/, '')
        if (!trimmed)
          continue
        const addr = parseDisasmAddress(trimmed)
        if (addr === null)
          continue
        map.set(addr, trimmed)
        list.push({ pc: addr, text: trimmed })
      }
    }
    list.sort((a, b) => a.pc - b.pc)
    return { map, list }
  }

  /**
   * Refresh cached memory copies. When diffing (every step after the
   *  first), differing byte runs become byte WriteEvents + writtenBytes
   *  entries. Must run BEFORE the step event is emitted.
   */
  function refreshMemoryCache(m: JsSpimModule, emitWrites: boolean): void {
    const nextData = m.getUserData().slice()
    const nextStack = m.getStack().slice()
    if (emitWrites) {
      const runs = [
        ...diffWindowBytes(cachedData, DATA_SEG_START, nextData, DATA_SEG_START),
        ...diffWindowBytes(cachedStack, STACK_TOP - cachedStack.length * 4, nextStack, STACK_TOP - nextStack.length * 4),
      ]
      for (const run of runs) {
        for (let a = run.address; a < run.address + run.length; a++)
          writtenBytes.add(a)
        emit({ seq: nextSeq++, at: null, kind: 'write', target: { kind: 'byte', address: run.address, length: run.length } } satisfies WriteEvent)
      }
    }
    cachedData = nextData
    cachedStack = nextStack
  }

  function writeSourceAndAssemble(m: JsSpimModule): void {
    const fs = window.FS
    if (!fs)
      throw new Error('JsSpim FS global not available — module may not be fully loaded')
    const bytes = new TextEncoder().encode(source.value)
    const stream = fs.open('input.s', 'w+')
    fs.write(stream, bytes, 0, bytes.byteLength, 0)
    fs.close(stream)
    m.init()
    pc.value = m.getSpecialRegVals()[0]
    pcToLine = buildPcToLine(m)
    const idx = buildDisasmIndex(m)
    pcToDisasm = idx.map
    disasmList = idx.list
    initialSp = m.getGeneralRegVals()[29]
    // Seed the memory cache and per-byte write tracking from the freshly
    // assembled image. refreshMemoryCache(m, false) populates cachedData /
    // cachedStack without emitting writes; then the program's non-zero
    // .data bytes seed writtenBytes so initialized data reads as "written"
    // while untouched zeros stay uninitialized. Runs on both init and reset.
    refreshMemoryCache(m, false)
    writtenBytes = new Set<number>()
    for (let i = 0; i < cachedData.length; i++) {
      const word = cachedData[i]
      if (word === 0)
        continue
      for (let b = 0; b < 4; b++) {
        if ((word >>> (b * 8)) & 0xFF)
          writtenBytes.add(DATA_SEG_START + i * 4 + b)
      }
    }
  }

  function init(): void {
    if (disposed)
      return
    lastStep.value = emptyEffects()
    stepBatch = null
    eventLog.value = []
    nextSeq = 0
    stdout.value = ''
    seenNoise.clear()
    adapterError.value = null
    halted.value = true
    loading.value = true

    const currentGeneration = ++generation
    const assemble = (m: JsSpimModule) => {
      if (disposed || currentGeneration !== generation)
        return
      moduleRef.value = m
      try {
        writeSourceAndAssemble(m)
        halted.value = false
        loading.value = false
        version.value++
        emit({ seq: nextSeq++, at: null, kind: 'step' } satisfies StepEvent)
      }
      catch (e) {
        const message = e instanceof Error ? e.message : String(e)
        adapterError.value = { kind: 'parse', message, at: null }
        loading.value = false
        emit({ seq: nextSeq++, at: null, kind: 'error', errorKind: 'parse', message } satisfies ErrorEvent)
        version.value++
      }
    }
    // Prepared sessions assemble synchronously so a first Step executes once.
    if (moduleRef.value) {
      assemble(moduleRef.value)
    }
    else {
      loadJsSpimOnce().then(assemble).catch((e) => {
        if (disposed || currentGeneration !== generation)
          return
        const message = e instanceof Error ? e.message : String(e)
        adapterError.value = { kind: 'unsupported', message, at: null }
        loading.value = false
        emit({ seq: nextSeq++, at: null, kind: 'error', errorKind: 'unsupported', message } satisfies ErrorEvent)
        version.value++
      })
    }
  }

  function step() {
    lastStep.value = emptyEffects()
    // Loading: keep the Run loop alive, no-op until module is ready.
    if (loading.value)
      return { done: false, hitBreakpoint: false }
    const m = moduleRef.value
    if (!m || halted.value)
      return { done: true, hitBreakpoint: false }
    stepBatch = []
    const prevPc = pc.value
    const prevRegs = m.getGeneralRegVals().slice()
    let result: -1 | 0 | 1
    try {
      result = m.step(1, true)
    }
    catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      adapterError.value = { kind: 'runtime', message, at: null }
      emit({
        seq: nextSeq++,
        at: null,
        kind: 'error',
        errorKind: 'runtime',
        message,
      } satisfies ErrorEvent)
      // Preserve register and memory differences even when execution throws.
      pc.value = m.getSpecialRegVals()[0]
      for (const name of diffRegisterWrites(prevRegs, m.getGeneralRegVals(), GENERAL_REG_NAMES))
        emit({ seq: nextSeq++, at: null, kind: 'write', target: { kind: 'register', name } } satisfies WriteEvent)
      // Retain any observed partial memory effects from a failed instruction.
      refreshMemoryCache(m, true)
      lastStep.value = effectsFromEvents(stepBatch ?? [], true)
      stepBatch = null
      halted.value = true
      version.value++
      return { done: true, hitBreakpoint: false }
    }
    pc.value = m.getSpecialRegVals()[0]
    // Per-step register events. Writes come from diffing the register file;
    // reads from the disassembled operands of the instruction we just ran
    // (registers that changed count as writes, not reads — matches how the
    // UI tints, where write wins over read anyway).
    const writes = diffRegisterWrites(prevRegs, m.getGeneralRegVals(), GENERAL_REG_NAMES)
    const disasm = prevPc !== null ? pcToDisasm.get(prevPc >>> 0) : undefined
    if (disasm) {
      for (const name of parseRegisterOperands(disasm, GENERAL_REG_NAMES)) {
        if (!writes.includes(name))
          emit({ seq: nextSeq++, at: null, kind: 'ref', from: { kind: 'register', name }, to: null } satisfies RefEvent)
      }
    }
    for (const name of writes)
      emit({ seq: nextSeq++, at: null, kind: 'write', target: { kind: 'register', name } } satisfies WriteEvent)
    // Memory: diff the cached data/stack views against this step's snapshot,
    // emitting byte WriteEvents + updating writtenBytes. Must run before the
    // version bump / step event so all per-step events precede the step.
    refreshMemoryCache(m, true)
    lastStep.value = effectsFromEvents(stepBatch ?? [], true)
    stepBatch = null
    version.value++
    emit({
      seq: nextSeq++,
      at: null,
      kind: 'step',
    } satisfies StepEvent)
    if (result === 0) {
      halted.value = true
      emit({
        seq: nextSeq++,
        at: null,
        kind: 'halt',
        reason: 'exit',
      } satisfies HaltEvent)
      return { done: true, hitBreakpoint: false }
    }
    return { done: false, hitBreakpoint: result === -1 }
  }

  function reset(): void {
    generation++
    loading.value = false
    halted.value = true
    lastStep.value = emptyEffects()
    stepBatch = null
    eventLog.value = []
    nextSeq = 0
    stdout.value = ''
    seenNoise.clear()
    adapterError.value = null
    pc.value = null
    // Re-assemble against a freshly-init'd SPIM so registers, memory, $sp,
    // and the PC are wiped. Without this, reset() left the module in its
    // last-stepped state and the user-visible viz panes stayed populated.
    const m = moduleRef.value
    if (m) {
      try {
        writeSourceAndAssemble(m)
        halted.value = false
      }
      catch (e) {
        const message = e instanceof Error ? e.message : String(e)
        adapterError.value = { kind: 'parse', message, at: null }
      }
    }
    version.value++
  }

  // If the source code changes while the adapter is initialized, the user
  // needs to re-init to assemble fresh. We don't auto-reinit here — the host
  // already calls init() on Run/Step after edits.
  const stopSourceWatch = watch(source, () => {
    generation++
    loading.value = false
    lastStep.value = emptyEffects()
    halted.value = true
  })

  function dispose(): void {
    disposed = true
    generation++
    loading.value = false
    halted.value = true
    moduleRef.value = null
    stopSourceWatch()
    lastStep.value = emptyEffects()
    eventLog.value = []
  }

  return {
    id: 'mips-spim',
    prepare,
    contractVersion: CONTRACT_VERSION,
    state,
    version,
    recentEvents: eventLog,
    source: null,
    lastStep,
    memory: {
      get regions() {
        void version.value
        return computeMemoryRegions()
      },
      readByte(addr) {
        void version.value
        return readByteImpl(addr)
      },
      isByteWritten(addr) {
        void version.value
        return isByteWrittenImpl(addr)
      },
      // SPIM has no allocation/free concept — nothing is ever "dead", only
      // written or not.
      isByteDead: () => false,
      // SPIM memory is fixed little-endian; no byte-swap toggle.
      endianness: 'le',
      currentEndianness: 'le',
    },
    registers: {
      get info() {
        void version.value
        return MIPS_REGISTER_INFO
      },
      read(name) {
        void version.value
        return readRegisterImpl(name)
      },
    },
    disassembly: {
      at(address) {
        void version.value
        return pcToDisasm.get(address >>> 0) ?? null
      },
      window(targetPc, before, after) {
        void version.value
        if (disasmList.length === 0)
          return []
        // Binary-search the target. `disasmList` is sorted by pc.
        const target = targetPc >>> 0
        let lo = 0
        let hi = disasmList.length
        while (lo < hi) {
          const mid = (lo + hi) >>> 1
          if (disasmList[mid].pc < target)
            lo = mid + 1
          else
            hi = mid
        }
        const startIdx = Math.max(0, lo - before)
        const endIdx = Math.min(disasmList.length, lo + (disasmList[lo]?.pc === target ? 1 : 0) + after)
        return disasmList.slice(startIdx, endIdx).map(e => ({ address: e.pc, text: e.text }))
      },
    },
    // No symbol table crosses the wasm boundary: JsSpimModule (the
    // Emscripten surface this adapter wraps, declared above) exposes
    // registers/memory/disassembly but nothing like SPIM's internal label
    // table, so there's no source to build nameAt/addrOf from. MIPS symbols
    // ship once that vendor work exposes SPIM's symbol table (design §1
    // non-goals, §3.1).
    symbols: null,
    // No typed memory model — the DS view, FieldTable, and pointer arrows
    // stay dark for MIPS (design §3.1: jsspim opts out of the values lens).
    values: null,
    init,
    step,
    reset,
    dispose,
  }
}
