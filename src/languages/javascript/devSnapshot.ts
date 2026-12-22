import type { AdapterHandle } from '~/language-support/contract/adapter'

export function installDevSnapshot(adapter: AdapterHandle, templates: string[], isRunning: () => boolean) {
  ;(window as unknown as { __jsViz: unknown }).__jsViz = {
    templates,
    isRunning: () => isRunning(),
    isActive: () => !adapter.state.halted,
    snapshot() {
      // The object-graph analogue of __viz: instead of allocations + bytes +
      // edges keyed on hex addresses, roots + edges keyed on the JS producer's
      // synthetic Loc keys (`#id`, `f<frame>:<name>`). Sorted by key (edges by
      // from-then-to) so the golden is stable regardless of enumeration order.
      // roots()/pointers() self-tap the adapter version.
      const lens = adapter.values!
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
        halted: adapter.state.halted,
        pausedAtLine: adapter.state.currentLocation?.line ?? null,
        stdout: adapter.state.stdout,
        roots,
        edges,
        heapCount,
      }
    },
  }
}
