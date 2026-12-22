import { afterEach, describe, expect, it, vi } from 'vitest'
import { shallowRef } from 'vue'

function simulator(throwOnStep = false) {
  const registers = new Int32Array(32)
  const specials = new Int32Array([0x400000])
  const data = new Int32Array(2)
  return {
    init: vi.fn(),
    step: () => {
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
  vi.spyOn(document.head, 'appendChild').mockImplementation((node) => {
    const config = window.Module as { postRun: Array<() => void> }
    finishLoading = () => {
      window.Module = machine
      config.postRun[0]()
    }
    return node
  })
  vi.stubGlobal('FS', { open: () => ({}), write: (_stream: unknown, bytes: Uint8Array) => bytes.length, close: () => {} })
  const adapter = useJsSpimAdapter(shallowRef('li $t0, 42'))
  return { adapter, machine, load: () => finishLoading() }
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
