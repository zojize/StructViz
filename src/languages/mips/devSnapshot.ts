import type { AdapterHandle } from '~/language-support/contract/adapter'

export function installDevSnapshot(adapter: AdapterHandle, templates: string[], isRunning: () => boolean) {
  ;(window as unknown as { __mipsViz: unknown }).__mipsViz = {
    templates,
    isRunning: () => isRunning(),
    isActive: () => !adapter.state.halted,
    snapshot() {
      const hex = (v: number) => `0x${(v >>> 0).toString(16).padStart(8, '0')}`
      const regLens = adapter.registers!
      const registers: Record<string, string> = {}
      for (const name of regLens.info.map(i => i.name))
        registers[name] = hex(regLens.read(name))
      // Non-zero bytes in the pre-declared .data window (0x10010000 +4KB):
      // captures every user-visible store while ignoring argv/env scatter.
      // memory.readByte self-taps the adapter version — no separate tap
      // needed here.
      const data: Record<string, string> = {}
      const memory = adapter.memory
      for (let a = 0x10010000; a < 0x10010000 + 4096; a++) {
        const b = memory?.readByte(a)
        if (b)
          data[`0x${a.toString(16)}`] = b.toString(16).padStart(2, '0')
      }
      return {
        halted: adapter.state.halted,
        pc: hex(regLens.read('$pc')),
        pausedAtLine: adapter.state.currentLocation?.line ?? null,
        stdout: adapter.state.stdout,
        registers,
        data,
      }
    },
  }
}
