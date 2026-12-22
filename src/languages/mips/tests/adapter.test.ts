import { afterEach, describe, expect, it, vi } from 'vitest'
import { nextTick, shallowRef, watch } from 'vue'

function simulator(throwOnStep = false) {
  const registers = new Int32Array(32)
  const specials = new Int32Array([0x400000])
  const data = new Int32Array(2)
  return {
    init: vi.fn(),
    step: (): -1 | 0 | 1 => {
      registers[8] = 42
      specials[0] += 4
      data[0] = 7
      if (throwOnStep)
        throw new Error('instruction failed')
      return 0 as const
    },
    getGeneralRegVals: () => registers,
    getSpecialRegVals: () => specials,
    getUserData: () => data,
    getStack: () => new Int32Array(0),
    getUserText: () => '[0x00400000] 0x2408002a addiu $8, $0, 42 ; 1: li $t0, 42',
    getKernelText: () => '',
  }
}

afterEach(() => {
  vi.restoreAllMocks()
  Reflect.deleteProperty(window, 'Module')
  vi.unstubAllGlobals()
})

async function harness(throwOnStep = false) {
  vi.resetModules()
  const { useJsSpimAdapter } = await import('../adapter')
  const machine = simulator(throwOnStep)
  let finishLoading!: () => void
  let sinks!: { print: (text: string) => void, printErr: (text: string) => void }
  vi.spyOn(document.head, 'appendChild').mockImplementation((node) => {
    const config = window.Module as typeof sinks & { postRun: Array<() => void> }
    sinks = config
    finishLoading = () => {
      window.Module = machine
      config.postRun[0]()
    }
    return node
  })
  vi.stubGlobal('FS', { open: () => ({}), write: (_stream: unknown, bytes: Uint8Array) => bytes.length, close: () => {} })
  const code = shallowRef('li $t0, 42\nsw $t0, 0($sp)\nsyscall')
  const adapter = useJsSpimAdapter(code)
  const source = adapter.source!
  return { adapter, source, code, machine, load: () => finishLoading(), output: () => sinks }
}

describe('mips adapter lifecycle and effects', () => {
  it('preserves partial register and memory differences on failure', async () => {
    const { adapter, load } = await harness(true)
    const ready = adapter.prepare()
    load()
    await ready
    adapter.init()
    expect(adapter.step().done).toBe(true)
    expect(adapter.state.error?.message).toBe('instruction failed')
    expect(adapter.lastStep.value.changes).toContainEqual({ kind: 'register', name: '$t0' })
    expect(adapter.lastStep.value.changes).toContainEqual({ kind: 'byte', address: 0x10000000, length: 1 })
    expect(adapter.lastStep.value.writes).toEqual([])
    adapter.dispose()
  })
  it('does not assemble after a pending initialization is disposed', async () => {
    const { adapter, machine, load } = await harness()
    adapter.init()
    adapter.dispose()
    load()
    await Promise.resolve()
    expect(machine.init).not.toHaveBeenCalled()
    expect(adapter.step().done).toBe(true)
  })
})

describe('instruction history', () => {
  it('restores register, output, memory, breakpoint and halt states without repeating syscalls', async ({ onTestFinished }) => {
    const { adapter, machine, load, output, source } = await harness()
    onTestFinished(adapter.dispose)
    const ready = adapter.prepare()
    load()
    await ready
    const data = 0x10000000
    const top = 0x80000000
    const registers = machine.getGeneralRegVals()
    const pc = machine.getSpecialRegVals()
    let stack = new Int32Array([0x1234])
    let words = new Int32Array([0xDE00, 0, 0, 0])
    registers[29] = top - 4
    machine.getStack = () => stack
    machine.getUserData = () => words
    machine.getUserText = () => [
      '[0x00400000] 0x2408002a addiu $8, $0, 42 ; 1: li $t0, 42',
      '[0x00400004] 0xafa80000 sw $8, 0($29) ; 2: sw $t0, 0($sp)',
      '[0x00400008] 0x0000000c syscall ; 3: syscall',
    ].join('\n')
    const execute = vi.spyOn(machine, 'step')
      .mockImplementationOnce(() => {
        registers[8] = 42
        registers[29] -= 8
        pc[0] += 4
        words[0] = 0xDE2A
        stack = new Int32Array([0, 0, 0x1234])
        return 1
      })
      .mockImplementationOnce(() => {
        stack[0] = 42
        words[0] = 0
        words = new Int32Array([...words, 0x12003400])
        output().print('once')
        pc[0] += 4
        return -1
      })
      .mockImplementationOnce(() => {
        registers[29] += 8
        stack = stack.slice(2)
        words = words.slice(0, 4)
        output().printErr('finished')
        pc[0] = 0x80000180
        return 0
      })
    adapter.init()
    const { history, registers: reg, memory } = adapter
    function snapshot() {
      return {
        state: { ...adapter.state },
        current: source.current(),
        events: adapter.recentEvents.value,
        effects: adapter.lastStep.value,
        regions: memory!.regions,
        registers: ['$t0', '$sp', '$pc'].map(name => reg!.read(name)),
        bytes: [data, data + 1, data + 17, data + 19, top - 12, top - 4].map(address =>
          [memory!.readByte(address), memory!.isByteWritten(address)]),
      }
    }
    const start = snapshot()
    expect(start.bytes[0]).toEqual([0, false])
    const first = adapter.step()
    const afterLoad = snapshot()
    expect(afterLoad.regions.some(region => region.id === 'stack')).toBe(true)
    expect(afterLoad.registers[0]).toBe(42)
    const second = adapter.step()
    const afterStore = snapshot()
    expect(second.hitBreakpoint).toBe(true)
    expect(afterStore.bytes[0]).toEqual([0, true])
    expect(afterStore.bytes[4]).toEqual([42, true])
    expect(afterStore.state.stdout).toBe('once\n')
    const updates = vi.fn()
    onTestFinished(watch(adapter.version, () => updates(history!.position), { flush: 'sync' }))
    await history!.seek(0)
    expect(updates.mock.calls).toEqual([[0]])
    expect(snapshot()).toEqual(start)
    expect(adapter.step()).toEqual(first)
    expect(snapshot()).toEqual(afterLoad)
    expect(adapter.step()).toEqual(second)
    expect(snapshot()).toEqual(afterStore)
    expect(execute).toHaveBeenCalledTimes(2)
    expect(adapter.step().done).toBe(true)
    const end = snapshot()
    expect(end.state.stdout).toBe('once\nfinished\n')
    expect(end.current).toMatchObject({ availability: 'foreign', label: 'kernel exception handler', anchorLine: 3 })
    expect(end.bytes[4][0]).toBeNull()
    expect(end.regions.some(region => region.id === 'stack')).toBe(false)
    await history!.seek(1)
    expect(snapshot()).toEqual(afterLoad)
    await history!.seek(2)
    expect(snapshot()).toEqual(afterStore)
    expect(adapter.step().done).toBe(true)
    expect(snapshot()).toEqual(end)
    expect(execute).toHaveBeenCalledTimes(3)
    expect(machine.init).toHaveBeenCalledOnce()
  })

  it('rewinds a failed instruction including partial writes and clears history after editing', async ({ onTestFinished }) => {
    const { adapter, machine, code, load } = await harness(true)
    onTestFinished(adapter.dispose)
    const ready = adapter.prepare()
    load()
    await ready
    const execute = vi.spyOn(machine, 'step')
    adapter.init()
    const history = adapter.history!
    adapter.step()
    const events = adapter.recentEvents.value
    expect(history.position).toBe(1)
    await history.seek(0)
    expect(adapter.state.error).toBeNull()
    expect(adapter.memory!.isByteWritten(0x10000000)).toBe(false)
    expect(adapter.registers!.read('$t0')).toBe(0)
    expect(adapter.lastStep.value.changes).toEqual([])
    expect(adapter.step().done).toBe(true)
    expect(adapter.state.error?.message).toBe('instruction failed')
    expect(adapter.recentEvents.value).toEqual(events)
    expect(execute).toHaveBeenCalledOnce()
    code.value = 'nop'
    await nextTick()
    expect(history.lastStep).toBe(0)
    expect(adapter.state.pc).toBeNull()
    expect(adapter.memory!.readByte(0x10000000)).toBeNull()
    expect(adapter.registers!.read('$t0')).toBe(0)
    expect(adapter.recentEvents.value).toEqual([])
    expect(adapter.disassembly!.at(0x400000)).toBeNull()
  })

  it('bounds the history independently of the event log and rejects invalid seeks', async ({ onTestFinished }) => {
    const { adapter, machine, load } = await harness()
    onTestFinished(adapter.dispose)
    const ready = adapter.prepare()
    load()
    await ready
    const reg = machine.getGeneralRegVals()
    machine.step = () => {
      reg[8]++
      machine.getUserData()[0] = reg[8]
      return 1
    }
    adapter.init()
    const history = adapter.history!
    for (let i = 0; i < 4100; i++)
      adapter.step()
    expect(history.lastStep).toBe(4100)
    expect(history.firstStep).toBe(4)
    const version = adapter.version.value
    for (const target of [3, 4101, 0.2, Number.NaN, 4100])
      await history.seek(target)
    const cancel = new AbortController()
    cancel.abort()
    await history.seek(4, cancel.signal)
    expect(adapter.version.value).toBe(version)
    await history.seek(history.firstStep)
    expect(adapter.registers!.read('$t0')).toBe(4)
    expect(adapter.memory!.readByte(0x10000000)).toBe(4)
    expect(adapter.recentEvents.value[0].seq).toBe(0)
    await history.seek(history.lastStep)
    expect(adapter.registers!.read('$t0')).toBe(4100)
    expect(adapter.recentEvents.value).toHaveLength(256)
    adapter.reset()
    expect([history.firstStep, history.position, history.lastStep]).toEqual([0, 0, 0])
  })
})
