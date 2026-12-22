import type { LanguageDefinition } from '~/language-support/definition'
import { createSession } from '~/language-support/session'
import { useJsSpimAdapter } from './adapter'
import { installDevSnapshot } from './devSnapshot'
import { registerMipsLanguage } from './editor'
import { templates } from './templates'

export default {
  id: 'mips',
  displayName: 'MIPS',
  editor: { language: 'mips', register: registerMipsLanguage },
  templates,
  createSession: (code, isRunning) => createSession(() => {
    const adapter = useJsSpimAdapter(code)
    if (import.meta.env.DEV)
      installDevSnapshot(adapter, Object.keys(templates.sources), isRunning)
    return { adapter, prepare: adapter.prepare }
  }),
} satisfies LanguageDefinition
