import type { LanguageDefinition } from '~/language-support/definition'
import { createSession } from '~/language-support/session'
import { createSourceParser } from '~/language-support/treeSitter'
import { useJsAdapter } from './adapter'
import grammarUrl from './assets/grammar.wasm?url'
import { installDevSnapshot } from './devSnapshot'
import { templates } from './templates'

export default {
  id: 'javascript',
  displayName: 'JavaScript',
  editor: { language: 'javascript' },
  templates,
  createSession: (code, isRunning) => createSession(() => {
    const parser = createSourceParser(code, grammarUrl)
    const adapter = useJsAdapter(code, parser.tree, parser.retain)
    if (import.meta.env.DEV)
      installDevSnapshot(adapter, Object.keys(templates.sources), isRunning)
    return { adapter, prepare: parser.prepare, dispose: parser.dispose }
  }),
} satisfies LanguageDefinition
