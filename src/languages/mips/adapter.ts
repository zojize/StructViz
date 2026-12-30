import type { Ref } from 'vue'
import type {
  AdapterError,
  AdapterEvent,
  AdapterHandle,
  AdapterState,
  ExecutionHistory,
  MemoryRegionView,
  RegisterInfo,
} from '~/language-support/contract/adapter'
import { computed, ref, watch } from 'vue'
import { CONTRACT_VERSION } from '~/language-support/contract/adapter'
import { effectsFromEvents, emptyEffects } from '~/language-support/effects'
import { canSeek } from '~/language-support/history'
import { diffRegisterWrites, filterSpimOutput, parseRegisterReads, parseSpimDiagnostic } from './helpers'
import { createInstructionHistory, DATA_SEG_START, STACK_TOP } from './history'
import { createMipsSource } from './source'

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
  getUserData: () => Uint32Array
  getKernelData: () => Int32Array
  getStack: () => Int32Array
  getUserText: () => string
  getKernelText: () => string
  // JsSpim's wasm.js exposes FS globally (not on Module). The demo's
  // index.js writes the source like:
  //   const stream = FS.open('input.s', 'w+'); FS.write(...); FS.close(...);
}

// JsSpim's spim.cpp passes the segment's byte count as the element count
// of a 32-bit view. Only that many bytes belong to the simulated data segment.
function userDataWords(module: JsSpimModule): Int32Array {
  const data = module.getUserData()
  return new Int32Array(data.buffer, data.byteOffset, data.length / Int32Array.BYTES_PER_ELEMENT)
}

interface EmscriptenFS {
  getStream: (fd: number) => { tty?: { input: number[], output: number[] } } | undefined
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
 * Where SPIM places user-declared `.data` by default. `la $s0, arr` for
 *  an `arr: .word ...` declaration resolves to this address (or just
 *  past, depending on packing). The pre-declared `.data` column is
 *  anchored here so the user lands directly on their data instead of
 *  64KB of zeros from the reserved extension.
 */
const USER_DATA_START = 0x10010000

// The bundled exceptions.s occupies user text up to its __eoth label.
const USER_TEXT_START = 0x00400024

function textOrigin(input: string[], line: number) {
  // A bare .text resumes the previous address. An explicit address can be
  // a literal or a previously defined assembler constant.
  let symbol: string | undefined
  for (let i = line - 2; i >= 0; i--) {
    if (symbol) {
      const assignment = input[i].match(/^\s*([\w.$]+)\s*=\s*(0x[\da-f]+|\d+)\b/i)
      if (assignment?.[1] === symbol)
        return Number(assignment[2])
      continue
    }
    const directive = input[i].match(/^\s*(?:[\w.$]+:\s*)*\.text\s+([\w.$]+)/i)
    if (!directive)
      continue
    const address = Number(directive[1])
    if (Number.isFinite(address))
      return address
    symbol = directive[1]
  }
  return USER_TEXT_START
}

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
/** Bytes of context before the start of a discovered region. */
const AUTO_PAD_BEFORE = 1024
/**
 * Two non-empty stretches separated by less than this many empty bytes
 *  collapse into a single region; bigger gaps split.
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
  modulePromise ??= loadJsSpim().catch((error) => {
    modulePromise = null
    throw error
  })
  return modulePromise
}

async function loadJsSpim(): Promise<JsSpimModule> {
  const base = `${import.meta.env.BASE_URL}jsspim/`
  // The bundled loader can leave postRun pending after a network failure.
  // Fetch both resources before installing its globals.
  async function download(file: string) {
    const response = await fetch(base + file)
    if (!response.ok)
      throw new Error(`Failed to load JsSpim ${file} (${response.status})`)
    return response.arrayBuffer()
  }
  const [wasmBinary, data] = await Promise.all([download('wasm.wasm'), download('wasm.data')])
  if (!WebAssembly.validate(wasmBinary))
    throw new Error('Invalid JsSpim wasm binary')
  return new Promise<JsSpimModule>((resolve, reject) => {
    const script = document.createElement('script')
    function fail(message: string) {
      script.remove()
      reject(new Error(message))
    }
    window.Module = {
      locateFile: (path: string) => base + path,
      wasmBinary,
      getPreloadedPackage: (_path: string, size: number) => {
        if (data.byteLength !== size)
          fail('Incomplete JsSpim data')
        return data
      },
      onAbort: () => fail('Failed to initialize JsSpim'),
      print: (text: string) => activeSinks.print(text),
      printErr: (text: string) => activeSinks.printErr(text),
      postRun: [
        () => resolve(window.Module as unknown as JsSpimModule),
      ],
    }
    script.src = `${base}wasm.js`
    script.async = true
    script.onerror = () => fail('Failed to load JsSpim wasm loader')
    script.onload = () => {
      if (typeof (window.Module as { run?: unknown }).run !== 'function')
        fail('Incomplete JsSpim wasm loader')
    }
    document.head.appendChild(script)
  })
}

function firstInstruction() {
  return {
    done: true,
    hitBreakpoint: false,
    pc: null,
    anchorLine: 0,
    registers: new Int32Array(32),
    outputLength: 0,
    error: null,
    effects: emptyEffects(),
    events: [],
  }
}

function caughtError(e: unknown, kind: AdapterError['kind']): AdapterError {
  return { kind, message: e instanceof Error ? e.message : String(e), at: null }
}

export function useJsSpimAdapter(source: Ref<string>): AdapterHandle & { prepare: () => Promise<void> } {
  const version = ref(0)
  let timeline = createInstructionHistory(firstInstruction())
  const current = computed(() => {
    void version.value
    return timeline.current
  })

  const history: ExecutionHistory = {
    get firstStep() {
      void version.value
      return timeline.firstStep
    },
    get position() {
      void version.value
      return timeline.position
    },
    get lastStep() {
      void version.value
      return timeline.lastStep
    },
    seek(target, signal) {
      if (!canSeek(history, target, signal))
        return
      timeline.seek(target)
      version.value++
    },
  }

  let batch: AdapterEvent[] = []
  let nextSeq = 0
  let output = ''
  let module: JsSpimModule | null = null
  let disposed = false
  let loading = false
  let generation = 0

  async function prepare(): Promise<void> {
    const loaded = await loadJsSpimOnce()
    if (!disposed && !module) {
      module = loaded
      version.value++
    }
  }

  let sourceLineCount = 0
  /**
   * PC → source line map built from the disassembly after init. SPIM emits
   *  `[ADDR] HEX DECODED ; LINE: source_text` lines via getUserText(); we
   *  parse the LINE column to enable Monaco line highlighting on each step.
   *  The source lens displays the trap handler separately from user code.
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
   * Memoized memoryRegions scan — the auto-detect walk is O(data size);
   *  cache it per version so repeated renders within a step don't rescan.
   */
  let cachedRegions: MemoryRegionView[] | null = null
  let cachedRegionsVersion = -1

  // JsSpim emits synchronously during assembly and instruction execution.
  // Store one output string for the run and a visible length at each step.
  const seenNoise = new Set<string>()
  const stderrLines: string[] = []
  const kernelLines: string[] = []
  function appendOutput(text: string, stderr = false) {
    if (!text)
      return
    output += text
    if (!stderr)
      batch.push({ seq: nextSeq++, at: null, kind: 'stdout', text })
  }

  // Emscripten keeps the entire line in the tty until its print callback
  // returns. Decode only new bytes, even when a character spans instructions.
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true })
  let pendingBytes = 0
  function decodeLine(mode: 'partial' | 'flush') {
    const bytes = window.FS?.getStream(1)?.tty?.output ?? []
    const stream = mode === 'partial'
    if (stream && bytes.length <= pendingBytes)
      return ''
    const text = decoder.decode(Uint8Array.from(bytes.slice(pendingBytes)), { stream })
    pendingBytes = stream ? bytes.length : 0
    return text
  }

  function writeOutput(text: string, stderr: boolean) {
    if (disposed)
      return
    const { pc, registers } = timeline.current
    const kernel = (pc ?? 0) >= 0x80000000
    // Print string, print character and write to stdout can emit a bare newline.
    const syscall = registers[2]
    const writesToTerminal = syscall === 4 || syscall === 11 || (syscall === 15 && registers[4] === 1)
    const printing = writesToTerminal && pc !== null && /\bsyscall\b/.test(pcToDisasm.get(pc)?.split(';')[0] ?? '')
    if (!stderr && (pendingBytes || printing)) {
      if (pendingBytes)
        text = decodeLine('flush')
      if (!kernel) {
        // JsSpim adds a newline to flush stdout on exit. Only keep newlines
        // that came from an instruction writing to the terminal.
        appendOutput(printing ? `${text}\n` : text)
        return
      }
    }
    // Terminal deduplication must not hide a fault from the current instruction.
    if (stderr)
      stderrLines.push(...text.split('\n'))
    else if (kernel)
      kernelLines.push(...text.split('\n'))
    const filtered = filterSpimOutput(text, seenNoise)
    if (filtered.length)
      appendOutput(`${filtered.join('\n')}\n`, stderr)
  }
  activeSinks = {
    print: text => writeOutput(text, false),
    printErr: text => writeOutput(text, true),
  }

  function readByteImpl(address: number): number | null {
    const addr = address >>> 0
    const { data, stack } = timeline
    if (addr >= DATA_SEG_START && addr < DATA_SEG_START + data.byteLength)
      return (data[(addr - DATA_SEG_START) >> 2] >>> ((addr & 3) * 8)) & 0xFF
    const stackBase = STACK_TOP - stack.byteLength
    if (addr >= stackBase && addr < STACK_TOP)
      return (stack[(addr - stackBase) >> 2] >>> ((addr & 3) * 8)) & 0xFF
    return null
  }

  function readRegisterImpl(name: string): number {
    const idx = GENERAL_REG_NAMES.indexOf(name as typeof GENERAL_REG_NAMES[number])
    if (idx >= 0)
      return current.value.registers[idx]
    if (name === '$pc' || name === 'PC')
      return current.value.pc ?? 0
    return 0
  }

  function computeMemoryRegions(): MemoryRegionView[] {
    if (cachedRegionsVersion === version.value && cachedRegions)
      return cachedRegions
    if (!module)
      return []
    const regions: MemoryRegionView[] = []

    // Pre-declared .data column anchored at SPIM's user-data start
    // (0x10010000). User-declared `.data` lands here; bytes below this
    // (the static-data extension) and above this window are detected separately.
    const preDeclStart = USER_DATA_START - DATA_SEG_START
    const preDeclEnd = preDeclStart + PRE_DECLARED_DATA_SIZE
    regions.push({
      id: 'data',
      base: USER_DATA_START,
      size: PRE_DECLARED_DATA_SIZE,
      label: '.data',
    })

    // Only static data needs the non-zero scan. Runtime allocations have
    // exact bounds, even when every byte is still zero.
    const data = timeline.data
    const staticData = data.subarray(0, timeline.initialDataWords)
    const wPerChunk = CHUNK_SIZE / 4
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
    for (let off = 0; off < staticData.byteLength; off += CHUNK_SIZE) {
      // Skip the range covered by the pre-declared .data column.
      if (off >= preDeclStart && off < preDeclEnd) {
        if (runFirstContent >= 0)
          commit()
        continue
      }
      const wOff = off / 4
      let nz = false
      for (let i = 0; i < wPerChunk && wOff + i < staticData.length; i++) {
        if (staticData[wOff + i] !== 0) {
          nz = true
          break
        }
      }
      if (nz) {
        if (runFirstContent < 0)
          runFirstContent = off
        runEnd = Math.min(off + CHUNK_SIZE, staticData.byteLength)
      }
      else if (runFirstContent >= 0 && off - runEnd > AUTO_GAP_MERGE) {
        commit()
      }
    }
    // sbrk extends the data segment. Seeking changes the displayed extent.
    if (data.byteLength > staticData.byteLength) {
      if (runFirstContent < 0)
        runFirstContent = staticData.byteLength
      runEnd = data.byteLength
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
    const sp = current.value.registers[29]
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
    get halted() { return current.value.done && !loading },
    get pc() { return current.value.pc },
    get currentLocation() {
      const pc = current.value.pc
      const line = pc === null ? null : pcToLine.get(pc)
      return line ? { line } : null
    },
    get stdout() { return output.slice(0, current.value.outputLength) },
    get error() { return current.value.error },
  }

  function userLine(pc: number, fallback = 0) {
    const line = pcToLine.get(pc)
    return line && line <= sourceLineCount ? line : fallback
  }

  function buildPcToLine(text: string, input: string[]): Map<number, number> {
    const map = new Map<number, number>()
    const placedLines = new Set<number>()
    for (const ln of text.split('\n')) {
      const pc = parseDisasmAddress(ln)
      if (pc === null)
        continue
      // SPIM annotates only the first instruction emitted for each source
      // line. Continue that mapping within an expansion, never across a gap.
      const annotation = ln.match(/^[^;]*;\s*(\d+):\s*(.*)/)
      const line = annotation ? Number(annotation[1]) : map.get(pc - 4)
      if (line === undefined)
        continue
      // Startup and user code can have identical line numbers and text.
      // SPIM emits one annotation per source line in address order.
      if (pc < USER_TEXT_START && annotation) {
        const opcode = input[line - 1]?.trim().replace(/^(?:[\w.$]+:\s*)+/, '')
        if (opcode !== annotation[2].trimEnd() || placedLines.has(line) || pc < textOrigin(input, line))
          continue
        placedLines.add(line)
      }
      map.set(pc, line)
    }
    return map
  }

  function parseDisasmAddress(text: string): number | null {
    const m = text.match(/^\[0x([0-9a-f]+)\]/i)
    if (!m)
      return null
    return Number.parseInt(m[1], 16) >>> 0
  }

  function buildDisasmIndex(userText: string, kernelText: string): {
    map: Map<number, string>
    list: Array<{ pc: number, text: string }>
  } {
    const map = new Map<number, string>()
    const list: Array<{ pc: number, text: string }> = []
    for (const source of [userText, kernelText]) {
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

  function clearRun() {
    generation++
    loading = false
    timeline = createInstructionHistory(firstInstruction())
    output = ''
    decoder.decode()
    pendingBytes = 0
    seenNoise.clear()
    stderrLines.length = 0
    kernelLines.length = 0
    batch = []
    nextSeq = 0
    initialSp = 0
    pcToDisasm.clear()
    pcToLine.clear()
    disasmList = []
    sourceLineCount = 0
  }

  function report({ kind, message, at }: AdapterError) {
    batch.push({ seq: nextSeq++, at, kind: 'error', errorKind: kind, message })
  }

  function failToStart(error: AdapterError) {
    loading = false
    report(error)
    timeline = createInstructionHistory({ ...firstInstruction(), error, events: batch, outputLength: output.length })
    version.value++
  }

  function assemble(m: JsSpimModule, emitStep: boolean) {
    try {
      const fs = window.FS
      if (!fs)
        throw new Error('JsSpim FS global not available — module may not be fully loaded')
      // JsSpim resets the CPU but reuses Emscripten's terminal. Unread
      // characters and unterminated output belong to the previous run.
      for (const fd of [0, 1, 2]) {
        const tty = fs.getStream(fd)?.tty
        if (tty) {
          tty.input.length = 0
          tty.output.length = 0
        }
      }
      const bytes = new TextEncoder().encode(source.value)
      const stream = fs.open('input.s', 'w+')
      fs.write(stream, bytes, 0, bytes.byteLength, 0)
      fs.close(stream)
      m.init()
      const diagnostic = parseSpimDiagnostic(stderrLines)
      if (diagnostic?.kind === 'parse') {
        failToStart(diagnostic)
        return
      }
      const input = source.value.split('\n')
      sourceLineCount = input.length
      const userText = m.getUserText()
      pcToLine = buildPcToLine(userText, input)
      const idx = buildDisasmIndex(userText, m.getKernelText())
      pcToDisasm = idx.map
      disasmList = idx.list
      const registers = m.getGeneralRegVals().slice()
      initialSp = registers[29]
      const pc = m.getSpecialRegVals()[0] >>> 0
      if (emitStep)
        batch.push({ seq: nextSeq++, at: null, kind: 'step' })
      timeline = createInstructionHistory({
        ...firstInstruction(),
        done: false,
        registers,
        pc,
        anchorLine: userLine(pc),
        outputLength: output.length,
        events: batch,
      }, userDataWords(m).slice(), m.getStack().slice())
      loading = false
      version.value++
    }
    catch (e) {
      failToStart(caughtError(e, 'parse'))
    }
  }

  function init(): void {
    if (disposed)
      return
    clearRun()
    // Prepared sessions assemble synchronously so a first Step executes once.
    if (module) {
      assemble(module, true)
      return
    }
    loading = true
    version.value++
    const requested = generation
    loadJsSpimOnce().then((m) => {
      if (requested !== generation)
        return
      module = m
      assemble(m, true)
    }).catch((e) => {
      if (requested === generation)
        failToStart(caughtError(e, 'unsupported'))
    })
  }

  function step() {
    if (loading)
      return { done: false, hitBreakpoint: false }
    const previous = timeline.current
    if (!module || previous.done)
      return { done: true, hitBreakpoint: false }
    if (timeline.position < timeline.lastStep) {
      timeline.seek(timeline.position + 1)
      const { done, hitBreakpoint } = timeline.current
      version.value++
      return { done, hitBreakpoint }
    }

    batch = []
    stderrLines.length = 0
    kernelLines.length = 0
    let result: -1 | 0 | 1 = 0
    let error: AdapterError | null = null
    try {
      result = module.step(1, true)
      // exceptions.s flushes its fatal exception summary to stdout on kernel exit.
      const diagnostic = parseSpimDiagnostic(stderrLines) ?? (result === 0 ? parseSpimDiagnostic(kernelLines) : null)
      if (diagnostic?.kind === 'runtime')
        error = diagnostic
    }
    catch (e) {
      error = caughtError(e, 'runtime')
    }

    // Kernel diagnostics must stay buffered for whole-line filtering.
    if ((previous.pc ?? 0) < 0x80000000)
      appendOutput(decodeLine('partial'))
    const pc = module.getSpecialRegVals()[0] >>> 0
    const registers = module.getGeneralRegVals().slice()
    const disasm = previous.pc !== null ? pcToDisasm.get(previous.pc) : undefined
    if (disasm && !error) {
      for (const name of parseRegisterReads(disasm, GENERAL_REG_NAMES))
        batch.push({ seq: nextSeq++, at: null, kind: 'ref', from: { kind: 'register', name }, to: null })
    }
    // Preserve observed changes even when the simulator throws mid-instruction.
    for (const name of diffRegisterWrites(previous.registers, registers, GENERAL_REG_NAMES))
      batch.push({ seq: nextSeq++, at: null, kind: 'write', target: { kind: 'register', name } })
    const change = timeline.diffMemory(userDataWords(module), module.getStack(), (address, length) => {
      batch.push({ seq: nextSeq++, at: null, kind: 'write', target: { kind: 'byte', address, length } })
    })
    if (error) {
      // SPIM may already have advanced the PC or entered the exception handler.
      const line = previous.pc === null ? 0 : userLine(previous.pc)
      if (line)
        error.at = { line }
      report(error)
    }
    else {
      batch.push({ seq: nextSeq++, at: null, kind: 'step' })
      if (result === 0)
        batch.push({ seq: nextSeq++, at: null, kind: 'halt', reason: 'exit' })
    }
    const status = { done: result === 0 || !!error, hitBreakpoint: result === -1 && !error }
    timeline.append({
      ...status,
      pc,
      anchorLine: userLine(pc, previous.anchorLine),
      registers,
      error,
      outputLength: output.length,
      effects: effectsFromEvents(batch, true),
      events: batch,
    }, change)
    version.value++
    return status
  }

  function reset() {
    clearRun()
    if (module)
      assemble(module, false)
    else
      version.value++
  }

  function invalidate() {
    clearRun()
    version.value++
  }

  const stopSourceWatch = watch(source, invalidate)
  function dispose() {
    disposed = true
    module = null
    stopSourceWatch()
    invalidate()
  }

  return {
    id: 'mips-spim',
    prepare,
    contractVersion: CONTRACT_VERSION,
    state,
    version,
    history,
    recentEvents: computed(() => {
      void version.value
      return timeline.recentEvents()
    }),
    source: createMipsSource({ state }, source, () => current.value.anchorLine),
    lastStep: computed(() => current.value.effects),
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
        return timeline.written.has(addr >>> 0)
      },
      // SPIM's sbrk grows the segment without freeing individual blocks.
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
