import type { Ref } from 'vue'
import type { AdapterHandle } from '~/language-support/contract/adapter'
import type { SourceLens } from '~/language-support/contract/source'

export function createMipsSource(adapter: Pick<AdapterHandle, 'state'>, code: Ref<string>, anchorLine?: () => number): SourceLens {
  return {
    current() {
      const line = adapter.state.currentLocation?.line
      const pc = adapter.state.pc
      if (line != null && line <= code.value.split('\n').length) {
        return { availability: 'user', highlightWhenHalted: true, range: { startLine: line, endLine: line, startColumn: 1, endColumn: 1, wholeLine: true } }
      }
      return pc == null
        ? { availability: 'none', range: null }
        : {
            availability: 'foreign',
            range: null,
            anchorLine: anchorLine?.(),
            label: pc >= 0x80000000 ? 'kernel exception handler' : 'startup trap handler',
          }
    },
    occurrences: () => [],
    statement: () => ({ reads: [], writes: [] }),
    errorRange(at) {
      if (!at || !Number.isInteger(at.line))
        return null
      const lines = code.value.split('\n')
      const line = Math.max(1, Math.min(at.line, lines.length))
      const text = lines[line - 1]
      const first = text.search(/\S/)
      if (first < 0)
        return null
      return { startLine: line, endLine: line, startColumn: first + 1, endColumn: text.trimEnd().length + 1 }
    },
  }
}
