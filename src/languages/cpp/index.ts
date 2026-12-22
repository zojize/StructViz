import type { LanguageDefinition } from '~/language-support/definition'
import { watch } from 'vue'
import { createSession } from '~/language-support/session'
import { createSourceParser } from '~/language-support/treeSitter'
import { useCppAdapter } from './adapter'
import grammarUrl from './assets/grammar.wasm?url'
import { installDevSnapshot } from './devSnapshot'
import { useCppInterpreter } from './runtime'
import { createCppSource } from './source'
import { templates } from './templates'

export default {
  id: 'cpp',
  displayName: 'C++',
  editor: { language: 'cpp' },
  templates,
  createSession: (code, isRunning) => createSession(() => {
    const parser = createSourceParser(code, grammarUrl)
    const cpp = useCppInterpreter(parser.tree, parser.retain)
    const core = useCppAdapter(cpp)
    watch(code, () => {
      if (!core.state.halted || core.recentEvents.value.length)
        core.reset()
    })
    const adapter = { ...core, source: createCppSource(core, cpp) }
    if (import.meta.env.DEV)
      installDevSnapshot(adapter, Object.keys(templates.sources), isRunning, () => cpp.context)
    return { adapter, prepare: parser.prepare, dispose: parser.dispose }
  }),
} satisfies LanguageDefinition
