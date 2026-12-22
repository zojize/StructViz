import type { InterpreterContext } from './runtime/types'
import type { AdapterHandle } from '~/language-support/contract/adapter'

export function installDevSnapshot(adapter: AdapterHandle, templates: string[], isRunning: () => boolean, getContext: () => Readonly<InterpreterContext>) {
  const addr = (n: number) => `0x${n.toString(16).padStart(4, '0')}`
  ;(window as unknown as { __viz: unknown }).__viz = {
    templates,
    isRunning: () => isRunning(),
    isActive: () => !adapter.state.halted,
    snapshot() {
      // Dogfood the values lens: allocations, live bytes, and pointer edges
      // all come off roots()/pointers()/memory.readByte (which self-tap the
      // adapter version). cpp always exposes both lenses.
      // cpp is a byte producer: every Loc is byte-backed, so `?? 0` never
      // fires — it only satisfies totality (no `!` assertions, task A1) and
      // keeps the snapshot output byte-identical.
      const lens = adapter.values!
      const mem = adapter.memory!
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
      const context = getContext()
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
}
