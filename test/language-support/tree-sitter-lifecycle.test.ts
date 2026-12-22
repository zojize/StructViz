import { describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, shallowRef } from 'vue'
import { createSourceParser } from '../../src/language-support/treeSitter'
import { useCppAdapter } from '../../src/languages/cpp/adapter'
import { useCppInterpreter } from '../../src/languages/cpp/runtime'
import { createCppSource } from '../../src/languages/cpp/source'
import { useJsAdapter } from '../../src/languages/javascript/adapter'

const jsGrammar = 'src/languages/javascript/assets/grammar.wasm'
const cppGrammar = 'src/languages/cpp/assets/grammar.wasm'

describe('source tree ownership', () => {
  it('releases obsolete editor trees immediately instead of retaining edit history', async () => {
    const scope = effectScope()
    const code = shallowRef('const count = 0;')
    const parser = scope.run(() => createSourceParser(code, jsGrammar))!
    await parser.prepare()
    try {
      for (let i = 1; i <= 100; i++) {
        const oldTree = parser.tree.value!
        const deleted = vi.spyOn(oldTree, 'delete')
        code.value = `const count = ${i};`
        expect(deleted).toHaveBeenCalledOnce()
        expect(parser.tree.value!.rootNode.text).toBe(code.value)
      }
      const deleted = vi.spyOn(parser.tree.value!, 'delete')
      parser.dispose()
      parser.dispose()
      code.value = 'const afterDisposal = true;'
      expect(deleted).toHaveBeenCalledOnce()
      expect(parser.tree.value).toBeUndefined()
    }
    finally {
      scope.stop()
      parser.dispose()
    }
  })

  it('keeps a paused C++ runtime and source inspection alive across edits, then releases on reset', async () => {
    const scope = effectScope()
    const code = shallowRef('int main() { int count = 1; count = count + 1; breakpoint(); }')
    const { parser, adapter, source } = scope.run(() => {
      const parser = createSourceParser(code, cppGrammar)
      const cpp = useCppInterpreter(parser.tree, parser.retain)
      const adapter = useCppAdapter(cpp)
      return { parser, adapter, source: createCppSource(adapter, cpp) }
    })!
    await parser.prepare()
    try {
      const oldTree = parser.tree.value!
      const oldDeleted = vi.spyOn(oldTree, 'delete')
      adapter.init()
      adapter.step()
      for (let i = 0; i < 20; i++) {
        const previous = parser.tree.value!
        const deleted = previous === oldTree ? oldDeleted : vi.spyOn(previous, 'delete')
        code.value = `int main() { int edited = ${i}; breakpoint(); }`
        expect(deleted).toHaveBeenCalledTimes(previous === oldTree ? 0 : 1)
      }
      expect(source.current().availability).toBe('user')
      expect(adapter.step().done).toBe(false)
      expect(adapter.state.error).toBeNull()
      expect(oldDeleted).not.toHaveBeenCalled()
      const currentDeleted = vi.spyOn(parser.tree.value!, 'delete')
      adapter.reset()
      expect(source.current().availability).toBe('none')
      expect(oldDeleted).toHaveBeenCalledOnce()
      expect(currentDeleted).not.toHaveBeenCalled()
      adapter.init()
      adapter.step()
      expect(adapter.state.error).toBeNull()
    }
    finally {
      adapter.dispose()
      scope.stop()
      parser.dispose()
    }
  })

  it('releases the JavaScript execution tree after an edit clears its AST-backed bindings', async () => {
    const scope = effectScope()
    const code = shallowRef('const item = { value: 1 }; console.log(item.value);')
    const { parser, adapter } = scope.run(() => {
      const parser = createSourceParser(code, jsGrammar)
      return { parser, adapter: useJsAdapter(code, parser.tree, parser.retain) }
    })!
    await parser.prepare()
    try {
      adapter.init()
      adapter.step()
      const deleted = vi.spyOn(parser.tree.value!, 'delete')
      expect(adapter.values!.roots().length).toBeGreaterThan(0)
      code.value = 'const replacement = 2;'
      expect(deleted).not.toHaveBeenCalled()
      await nextTick()
      expect(adapter.values!.roots()).toEqual([])
      expect(adapter.state.currentLocation).toBeNull()
      expect(deleted).toHaveBeenCalledOnce()
      adapter.init()
      adapter.step()
      expect(adapter.state.error).toBeNull()
      expect(adapter.values!.roots().some(node => node.label === 'replacement')).toBe(true)
    }
    finally {
      adapter.dispose()
      scope.stop()
      parser.dispose()
    }
  })

  it('keeps failed initialization source alive until reset', async () => {
    const scope = effectScope()
    const code = shallowRef('int main() { int value = 1; } unsupported source;')
    const { parser, adapter } = scope.run(() => {
      const parser = createSourceParser(code, cppGrammar)
      return { parser, adapter: useCppAdapter(useCppInterpreter(parser.tree, parser.retain)) }
    })!
    await parser.prepare()
    try {
      adapter.init()
      expect(adapter.state.error).not.toBeNull()
      const deleted = vi.spyOn(parser.tree.value!, 'delete')
      code.value = 'int main() { int value = 2; }'
      expect(deleted).not.toHaveBeenCalled()
      adapter.reset()
      expect(deleted).toHaveBeenCalledOnce()
      adapter.init()
      expect(adapter.state.error).toBeNull()
    }
    finally {
      adapter.dispose()
      scope.stop()
      parser.dispose()
    }
  })

  it('does not construct or parse after disposal during preparation', async () => {
    const scope = effectScope()
    const code = shallowRef('const item = 1;')
    const parser = scope.run(() => createSourceParser(code, jsGrammar))!
    const preparing = parser.prepare()
    parser.dispose()
    await preparing
    code.value = 'const changed = 2;'
    expect(parser.tree.value).toBeUndefined()
    scope.stop()
  })
})
