import type { Ref } from 'vue'
import type { Tree } from 'web-tree-sitter'
import { shallowRef, watch } from 'vue'
import { Language, Parser } from 'web-tree-sitter'

let initialization: Promise<void> | undefined

/** Parser and trees belong to one session; the WASM runtime is initialized once. */
export function createSourceParser(code: Ref<string>, grammar: string) {
  const tree = shallowRef<Tree>()
  let parser: Parser | undefined
  let disposed = false
  // The editor owns its current tree. A runtime explicitly leases the tree
  // backing its AST nodes until reset, including while paused after source edits.
  const trees = new Map<Tree, number>()
  function collect(source: Tree | undefined) {
    if (source && source !== tree.value && trees.get(source) === 0) {
      trees.delete(source)
      source.delete()
    }
  }
  function parse() {
    if (disposed)
      return
    const previous = tree.value
    const next = parser?.parse(code.value) ?? undefined
    if (next)
      trees.set(next, 0)
    tree.value = next
    collect(previous)
  }
  const stopSourceWatch = watch(code, parse, { flush: 'sync' })
  return {
    tree,
    /** Release only after the consumer has cleared every AST-backed reference. */
    retain(source: Tree): () => void {
      const count = trees.get(source)
      if (disposed || count === undefined)
        throw new Error('Cannot retain a tree outside its parser session')
      trees.set(source, count + 1)
      let released = false
      return () => {
        if (released || disposed)
          return
        released = true
        trees.set(source, trees.get(source)! - 1)
        collect(source)
      }
    },
    async prepare() {
      initialization ??= Parser.init().catch((error) => {
        initialization = undefined
        throw error
      })
      await initialization
      if (disposed)
        return
      const language = await Language.load(grammar)
      if (disposed)
        return
      parser = new Parser()
      parser.setLanguage(language)
      parse()
    },
    dispose() {
      if (disposed)
        return
      disposed = true
      stopSourceWatch()
      tree.value = undefined
      for (const owned of trees.keys())
        owned.delete()
      trees.clear()
      parser?.delete()
      parser = undefined
    },
  }
}
