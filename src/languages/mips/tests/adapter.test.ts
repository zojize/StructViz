import { afterEach, describe, expect, it, vi } from 'vitest'
import { nextTick, shallowRef, watch } from 'vue'

// Match JsSpim's binding, which exposes a word per byte of real data.
function userDataView(words: Int32Array) {
  const data = new Uint32Array(words.byteLength)
  data.set(words)
  return data
}

function simulator(throwOnStep = false) {
  const registers = new Int32Array(32)
  const specials = new Int32Array([0x400024])
  const data = userDataView(new Int32Array(2))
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
    getUserText: () => '[0x00400024] 0x2408002a addiu $8, $0, 42 ; 1: li $t0, 42',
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
  // Header and version for an empty WebAssembly module.
  vi.stubGlobal('fetch', async () => new Response(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0])))
  const script = Promise.withResolvers<() => void>()
  let sinks!: { print: (text: string) => void, printErr: (text: string) => void }
  vi.spyOn(document.head, 'appendChild').mockImplementation((node) => {
    const config = window.Module as typeof sinks & { postRun: Array<() => void> }
    sinks = config
    script.resolve(() => {
      window.Module = machine
      config.postRun[0]()
    })
    return node
  })
  const tty = { input: [] as number[], output: [] as number[] }
  vi.stubGlobal('FS', { getStream: (fd: number) => fd === 1 ? { tty } : undefined, open: () => ({}), write: (_stream: unknown, bytes: Uint8Array) => bytes.length, close: () => {} })
  const code = shallowRef('li $t0, 42\nsw $t0, 0($sp)\nsyscall')
  const adapter = useJsSpimAdapter(code)
  const source = adapter.source!
  return { adapter, source, code, machine, tty, load: () => script.promise.then(finish => finish()), output: () => sinks }
}

async function preparedHarness() {
  const context = await harness()
  const ready = context.adapter.prepare()
  await context.load()
  await ready
  return context
}

async function atSyscall(syscall: number) {
  const context = await preparedHarness()
  const { machine } = context
  const pc = machine.getSpecialRegVals()[0]
  machine.getUserText = () => `[0x${pc.toString(16)}] 0x0000000c syscall ; 3: syscall`
  const registers = machine.getGeneralRegVals()
  registers[2] = syscall
  return { ...context, registers }
}

describe('assembler and runtime diagnostics', () => {
  it('stops assembly before reading broken memory and clears the diagnostic on reassembly', async ({ onTestFinished }) => {
    const { adapter, machine, output } = await preparedHarness()
    onTestFinished(adapter.dispose)
    const execute = vi.spyOn(machine, 'step')
    const disassemble = vi.spyOn(machine, 'getUserText')
    const message = 'Register number out of range'
    const diagnostic = `spim: (parser) ${message} on line 2 of file input.s`
    machine.init.mockImplementationOnce(() => {
      output().printErr('Based on <a href="spim">SPIM</a>')
      output().printErr(`${diagnostic}\n  sw $32, 0($sp)\n     ^`)
    })
    adapter.init()
    expect(adapter.state.error).toEqual({ kind: 'parse', message, at: { line: 2 } })
    expect(adapter.state.halted).toBe(true)
    expect(adapter.state.pc).toBeNull()
    expect(adapter.state.stdout).toContain(diagnostic)
    expect(adapter.recentEvents.value).toEqual([{ seq: 0, kind: 'error', errorKind: 'parse', message, at: { line: 2 } }])
    expect(adapter.step()).toEqual({ done: true, hitBreakpoint: false })
    expect(adapter.history!.lastStep).toBe(0)
    expect(disassemble).not.toHaveBeenCalled()
    expect(execute).not.toHaveBeenCalled()

    adapter.reset()
    expect(adapter.state.error).toBeNull()
    expect(adapter.state.halted).toBe(false)
    expect(adapter.state.stdout).toBe('')
    expect(adapter.recentEvents.value).toEqual([])
  })

  it.for([
    { message: 'Instruction references undefined symbol at 0x00400024', result: 0 },
    { message: 'Memory address out of bounds', result: 1 },
    { message: 'Exception 6  [Bad instruction address]', result: 0 },
  ] as const)('records and replays a fault at the executing instruction for $message', async ({ message, result }, { onTestFinished }) => {
    const { adapter, machine, output } = await preparedHarness()
    onTestFinished(adapter.dispose)
    const execute = vi.spyOn(machine, 'step').mockImplementation(() => {
      machine.getSpecialRegVals()[0] += 4
      machine.getGeneralRegVals()[8] = 42
      output().printErr(message)
      return result
    })
    adapter.init()
    expect(adapter.step()).toEqual({ done: true, hitBreakpoint: false })
    const error = { kind: 'runtime', message, at: { line: 1 } }
    expect(adapter.state.error).toEqual(error)
    expect(adapter.state.halted).toBe(true)
    expect(adapter.lastStep.value.changes).toEqual([{ kind: 'register', name: '$t0' }])
    const events = adapter.recentEvents.value
    expect(events.map(e => e.kind)).toEqual(['step', 'write', 'error'])
    expect(events.at(-1)).toMatchObject({ errorKind: 'runtime', message, at: error.at })
    await adapter.history!.seek(0)
    expect(adapter.state.error).toBeNull()
    expect(adapter.state.stdout).toBe('')
    expect(adapter.step().done).toBe(true)
    expect(adapter.state.error).toEqual(error)
    expect(adapter.state.stdout).toBe(`${message}\n`)
    expect(adapter.recentEvents.value).toEqual(events)
    expect(execute).toHaveBeenCalledOnce()
  })

  it('leaves faults at unmapped addresses unlocated', async ({ onTestFinished }) => {
    const { adapter, machine, output } = await preparedHarness()
    onTestFinished(adapter.dispose)
    const message = 'Attempt to execute non-instruction at 0x00400028'
    machine.getSpecialRegVals()[0] += 4
    machine.step = () => {
      output().printErr(message)
      output().printErr('Execution finished')
      return 0
    }
    adapter.init()
    expect(adapter.step().done).toBe(true)
    expect(adapter.state.error).toEqual({ kind: 'runtime', message, at: null })
  })

  it('recognizes the halting kernel exception even if the user printed the same text', async ({ onTestFinished }) => {
    const { adapter, machine, output, tty } = await preparedHarness()
    onTestFinished(adapter.dispose)
    const message = 'Exception 6  [Bad instruction address]'
    vi.spyOn(machine, 'step').mockImplementationOnce(() => {
      output().print(message)
      machine.getSpecialRegVals()[0] = 0x800001F8
      return 1
    }).mockImplementationOnce(() => {
      tty.output = [...new TextEncoder().encode('  Exception ')]
      return 1
    }).mockImplementationOnce(() => {
      tty.output = []
      output().print(`  ${message} `)
      output().printErr('Execution finished')
      return 0
    })
    adapter.init()
    expect(adapter.step().done).toBe(false)
    expect(adapter.state.error).toBeNull()
    expect(adapter.step().done).toBe(false)
    expect(adapter.state.stdout).toBe(`${message}\n`)
    expect(adapter.step().done).toBe(true)
    expect(adapter.state.error).toEqual({ kind: 'runtime', message, at: null })
    expect(adapter.recentEvents.value.at(-1)).toMatchObject({ kind: 'error', errorKind: 'runtime' })
  })

  it('allows normal output, recoverable exceptions and a clean exit', async ({ onTestFinished }) => {
    const { adapter, machine, output } = await preparedHarness()
    onTestFinished(adapter.dispose)
    vi.spyOn(machine, 'step').mockImplementationOnce(() => {
      output().printErr('Exception occurred at PC=0x00400024\n  Bad address in data/stack read: 0x00000064')
      output().print('  Exception 7  [Bad data address]  occurred and ignored')
      return 1
    }).mockImplementationOnce(() => {
      output().print('Memory address out of bounds')
      output().print('Exception 6  [Bad instruction address]')
      output().printErr('Execution finished')
      return 0
    })
    adapter.init()
    expect(adapter.step().done).toBe(false)
    expect(adapter.state.error).toBeNull()
    expect(adapter.step().done).toBe(true)
    expect(adapter.state.error).toBeNull()
    expect(adapter.state.stdout).toContain('Memory address out of bounds')
    expect(adapter.recentEvents.value.at(-1)).toMatchObject({ kind: 'halt', reason: 'exit' })
  })
})

describe('unsigned MIPS addresses', () => {
  it('uses unsigned 32-bit addresses for both source annotations and byte windows', async ({ onTestFinished }) => {
    const { adapter, machine } = await preparedHarness()
    onTestFinished(adapter.dispose)
    const pc = 0x80000180
    machine.getSpecialRegVals()[0] = pc
    machine.getUserText = () => [
      '[0x80000180] 0x00000000 nop ; 1: nop',
      '[0x180000184] 0x00000000 nop ; 2: nop',
    ].join('\n')
    machine.getUserData()[0] = 0x12345678
    machine.getStack = () => new Int32Array([0xAB000000])
    adapter.init()
    expect(adapter.state.pc).toBe(pc)
    expect(adapter.state.currentLocation).toEqual({ line: 1 })
    expect(adapter.disassembly!.at(pc | 0)).toContain('nop')
    const memory = adapter.memory!
    expect(memory.readByte(0x110000000)).toBe(0x78)
    expect(memory.isByteWritten(0x110000000)).toBe(true)
    expect(memory.readByte(0x7FFFFFFF)).toBe(0xAB)
    for (const address of [0x0FFFFFFF, 0x10000008, 0x7FFFFFFB, 0x80000000, pc, pc | 0, 0xFFFFFFFF])
      expect(memory.readByte(address)).toBeNull()
    adapter.step()
    expect(adapter.state.pc).toBe(pc + 4)
    expect(adapter.state.currentLocation).toEqual({ line: 2 })
  })
})

describe('mips adapter lifecycle and effects', () => {
  it('does not mirror a stack store in the oversized JsSpim data view', async ({ onTestFinished }) => {
    const { adapter, machine } = await preparedHarness()
    onTestFinished(adapter.dispose)
    // JsSpim reports a byte count as the number of words in this view.
    const data = new Uint32Array(new ArrayBuffer(36), 4, 8)
    const stack = new Int32Array(data.buffer, data.byteOffset + 8, 1)
    data[1] = 0xFF000000
    machine.getUserData = () => data
    machine.getStack = () => stack
    machine.step = () => {
      stack[0] = 42
      return 1
    }
    adapter.init()
    const memory = adapter.memory!
    expect(memory.readByte(0x10000007)).toBe(0xFF)
    expect(memory.readByte(0x10000008)).toBeNull()
    const checkStore = () => {
      adapter.step()
      expect(memory.readByte(0x7FFFFFFC)).toBe(42)
      expect(memory.isByteWritten(0x10000008)).toBe(false)
      expect(adapter.lastStep.value.changes).toEqual([{ kind: 'byte', address: 0x7FFFFFFC, length: 1 }])
    }
    checkStore()
    await adapter.history!.seek(0)
    expect(memory.readByte(0x7FFFFFFC)).toBe(0)
    checkStore()
  })

  it('preserves partial register and memory differences on failure', async () => {
    const { adapter, load } = await harness(true)
    const ready = adapter.prepare()
    await load()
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
    await load()
    await Promise.resolve()
    expect(machine.init).not.toHaveBeenCalled()
    expect(adapter.step().done).toBe(true)
  })
})

describe('instruction history', () => {
  it('tracks zero-filled allocations by extent without reporting byte writes', async ({ onTestFinished }) => {
    const { adapter, machine } = await preparedHarness()
    onTestFinished(adapter.dispose)
    // Static data can end partway through a display block.
    const initialBytes = 0x20004
    const start = 0x10000000 + initialBytes
    let words = new Int32Array(initialBytes / 4)
    machine.getUserData = () => userDataView(words)
    machine.step = () => {
      words = new Int32Array(words.length + 1)
      return 1
    }
    adapter.init()
    const memory = adapter.memory!
    function checkAllocation(bytes: number) {
      const regions = memory.regions.filter(region => region.auto)
      expect(regions).toHaveLength(bytes ? 1 : 0)
      if (bytes) {
        expect(regions[0].firstContentAddress).toBe(start)
        expect(regions[0].base + regions[0].size).toBe(start + bytes)
        expect(memory.readByte(start + bytes - 1)).toBe(0)
        expect(memory.isByteWritten(start)).toBe(false)
      }
      expect(memory.readByte(start + bytes)).toBeNull()
      expect(adapter.lastStep.value.changes).toEqual([])
    }
    checkAllocation(0)
    adapter.step()
    checkAllocation(4)
    adapter.step()
    checkAllocation(8)
    await adapter.history!.seek(1)
    checkAllocation(4)
    await adapter.history!.seek(0)
    checkAllocation(0)
    await adapter.history!.seek(2)
    checkAllocation(8)
  })

  it.for([
    { directive: '# .text 0x00400018', address: 0x400024 },
    { directive: '.text 0x00400004', address: 0x400004 },
    { directive: '.text 0x00400018', address: 0x400018 },
    { directive: '.text 4194332', address: 0x40001C },
    { directive: 'ENTRY = 0x00400020\n.text ENTRY', address: 0x400020 },
  ])('attributes a matching startup nop to the correct instruction with $directive', async ({ directive, address }, { onTestFinished }) => {
    const { adapter, machine, code } = await preparedHarness()
    onTestFinished(adapter.dispose)
    const lines = directive.split('\n')
    lines[189 - 1] = 'nop'
    code.value = lines.join('\n')
    await nextTick()
    const startup = 0x400018
    const addresses = [...new Set([startup, address])].sort((a, b) => a - b)
    machine.getUserText = () => addresses.map(addr => `[0x${addr.toString(16)}] 0x00000000 nop ; 189: nop`).join('\n')
    const pc = machine.getSpecialRegVals()
    pc[0] = startup
    machine.step = () => {
      pc[0] = address
      return 1
    }
    adapter.init()
    const atStartup = address === startup ? { line: 189 } : null
    expect(adapter.state.currentLocation).toEqual(atStartup)
    adapter.step()
    expect(adapter.state.currentLocation).toEqual({ line: 189 })
    await adapter.history!.seek(0)
    expect(adapter.state.currentLocation).toEqual(atStartup)
  })

  it('distinguishes startup annotations from code placed within the startup segment', async ({ onTestFinished }) => {
    const { adapter, machine, code } = await preparedHarness()
    onTestFinished(adapter.dispose)
    code.value = `.text 0x00400004\nentry: li $t0, 123456\n${'# source comment\n'.repeat(200)}`
    await nextTick()
    machine.getUserText = () => [
      '[0x00400000] 0x8fa40000 lw $4, 0($29) ; 183: lw $a0 0($sp) # argc',
      '[0x00400004] 0x3c010001 lui $1, 1 ; 2: li $t0, 123456',
      '[0x00400008] 0x3428e240 ori $8, $1, -7616',
      '[0x0040000c] 0x00041080 sll $2, $4, 2 ; 186: sll $v0 $a0 2',
    ].join('\n')
    const pc = machine.getSpecialRegVals()
    pc[0] = 0x400000
    machine.step = () => {
      pc[0] += 4
      return 1
    }
    adapter.init()
    expect(adapter.state.currentLocation).toBeNull()
    adapter.step()
    expect(adapter.state.currentLocation).toEqual({ line: 2 })
    adapter.step()
    expect(adapter.state.currentLocation).toEqual({ line: 2 })
    adapter.step()
    expect(adapter.state.currentLocation).toBeNull()
  })

  it('keeps expanded instructions on their source line without crossing address gaps', async ({ onTestFinished }) => {
    const { adapter, machine, source, code } = await preparedHarness()
    onTestFinished(adapter.dispose)
    code.value = 'li $t0, 123456\nnop'
    await nextTick()
    machine.getUserText = () => [
      '[0x00400024] 0x3c010001 lui $1, 1 ; 1: li $t0, 123456',
      '[0x00400028] 0x3428e240 ori $8, $1, -7616',
      '[0x0040002c] 0x00000000 nop ; 2: nop',
      '[0x00400034] 0x00000000 nop',
    ].join('\n')
    const pc = machine.getSpecialRegVals()
    machine.step = () => {
      pc[0] += pc[0] === 0x40002C ? 8 : 4
      return 1
    }
    adapter.init()
    adapter.step()
    expect(source.current()).toMatchObject({ availability: 'user', range: { startLine: 1 } })
    adapter.step()
    expect(adapter.state.currentLocation).toEqual({ line: 2 })
    adapter.step()
    expect(adapter.state.currentLocation).toBeNull()
    await adapter.history!.seek(1)
    expect(adapter.state.currentLocation).toEqual({ line: 1 })
    adapter.step()
    expect(adapter.state.currentLocation).toEqual({ line: 2 })
  })

  it.for([4, 15])('preserves blank and space-only lines from syscall %i without adding an exit line', async (syscall, { onTestFinished }) => {
    const { adapter, machine, output, registers } = await atSyscall(syscall)
    onTestFinished(adapter.dispose)
    if (syscall === 15)
      registers[4] = 1
    const execute = vi.spyOn(machine, 'step')
      .mockImplementationOnce(() => {
        for (const line of ['Header', '', '   ', 'Footer'])
          output().print(line)
        registers[2] = 11
        return 1
      })
      .mockImplementationOnce(() => {
        output().print('')
        registers[2] = 10
        return 1
      })
      .mockImplementationOnce(() => {
        output().print('')
        output().printErr('Execution finished')
        return 0
      })
    adapter.init()
    const lines = 'Header\n\n   \nFooter\n'
    const expected = [lines, `${lines}\n`, `${lines}\n`]
    for (let pass = 0; pass < 2; pass++) {
      await adapter.history!.seek(0)
      expect(adapter.state.stdout).toBe('')
      for (const text of expected) {
        adapter.step()
        expect(adapter.state.stdout).toBe(text)
      }
    }
    expect(execute).toHaveBeenCalledTimes(3)
    expect(adapter.recentEvents.value.filter(e => e.kind === 'stdout').map(e => e.text).join('')).toBe(expected.at(-1))
  })

  it('shows complete UTF-8 characters on their print steps without an extra event on exit', async ({ onTestFinished }) => {
    const { adapter, machine, output, tty, registers } = await atSyscall(4)
    onTestFinished(adapter.dispose)
    const execute = vi.spyOn(machine, 'step')
      .mockImplementationOnce(() => {
        tty.output.push(65, 32, 0xE2)
        return 1
      })
      .mockImplementationOnce(() => {
        tty.output.push(0x82, 0xAC)
        return 1
      })
      .mockImplementationOnce(() => {
        tty.output.push(32, 51)
        output().print('A € 3')
        tty.output = [66]
        registers[2] = 10
        return 1
      })
      .mockImplementationOnce(() => {
        output().print('B')
        tty.output = []
        return 0
      })
    adapter.init()
    const expected = ['', 'A ', 'A €', 'A € 3\nB', 'A € 3\nB']
    for (const text of expected.slice(1)) {
      adapter.step()
      expect(adapter.state.stdout).toBe(text)
    }
    for (let i = expected.length - 2; i >= 0; i--) {
      await adapter.history!.seek(i)
      expect(adapter.state.stdout).toBe(expected[i])
    }
    for (const text of expected.slice(1)) {
      adapter.step()
      expect(adapter.state.stdout).toBe(text)
    }
    expect(execute).toHaveBeenCalledTimes(4)
    const printed = adapter.recentEvents.value.filter(event => event.kind === 'stdout')
    expect(printed.map(event => event.text)).toEqual(['A ', '€', ' 3\n', 'B'])
  })

  it.for([10, 11])('finishes an incomplete UTF-8 sequence exactly once when syscall %i flushes the line', async (syscall, { onTestFinished }) => {
    const { adapter, machine, output, tty, registers } = await atSyscall(11)
    onTestFinished(adapter.dispose)
    vi.spyOn(machine, 'step')
      .mockImplementationOnce(() => {
        tty.output.push(0xE2)
        registers[2] = syscall
        registers[4] = 10
        return 1
      })
      .mockImplementationOnce(() => {
        // JsSpim decodes the lone byte as U+2000 before clearing the tty.
        output().print('\u2000')
        tty.output = []
        return syscall === 10 ? 0 : 1
      })
    adapter.init()
    adapter.step()
    expect(adapter.state.stdout).toBe('')
    adapter.step()
    const expected = syscall === 10 ? '\uFFFD' : '\uFFFD\n'
    expect(adapter.state.stdout).toBe(expected)
    await adapter.history!.seek(1)
    expect(adapter.state.stdout).toBe('')
    adapter.step()
    expect(adapter.state.stdout).toBe(expected)
  })

  it('restores register, output, memory, breakpoint and halt states without repeating syscalls', async ({ onTestFinished }) => {
    const { adapter, machine, load, output, source } = await harness()
    onTestFinished(adapter.dispose)
    const ready = adapter.prepare()
    await load()
    await ready
    const data = 0x10000000
    const top = 0x80000000
    const registers = machine.getGeneralRegVals()
    const pc = machine.getSpecialRegVals()
    let stack = new Int32Array([0x1234])
    let words = new Int32Array([0xDE00, 0, 0, 0])
    registers[29] = top - 4
    machine.getStack = () => stack
    machine.getUserData = () => userDataView(words)
    machine.getUserText = () => [
      '[0x00400024] 0x2408002a addiu $8, $0, 42 ; 1: li $t0, 42',
      '[0x00400028] 0xafa80000 sw $8, 0($29) ; 2: sw $t0, 0($sp)',
      '[0x0040002c] 0x0000000c syscall ; 3: syscall',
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
    expect(afterStore.regions.find(region => region.auto)).toMatchObject({ base: data, size: 20 })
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
    await load()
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
    expect(adapter.disassembly!.at(0x400024)).toBeNull()
  })

  it('bounds the history independently of the event log and rejects invalid seeks', async ({ onTestFinished }) => {
    const { adapter, machine, load } = await harness()
    onTestFinished(adapter.dispose)
    const ready = adapter.prepare()
    await load()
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
