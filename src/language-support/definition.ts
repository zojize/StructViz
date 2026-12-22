import type { Ref } from 'vue'
import type { AdapterHandle } from './contract/adapter'
import type { TemplateCategory } from '~/composables/templateSections'

export interface TemplateCatalog {
  storageKey: string
  defaultName: string
  sources: Record<string, string>
  categories: readonly TemplateCategory[]
}

export interface LanguageSession {
  adapter: AdapterHandle
  status: Readonly<Ref<'loading' | 'ready' | 'error'>>
  error: Readonly<Ref<string | null>>
  ready: Promise<void>
  disposed: boolean
  dispose: () => void
}

export interface LanguageDefinition {
  id: string
  displayName: string
  editor: { language: string, register?: () => void }
  templates: TemplateCatalog
  createSession: (code: Ref<string>, isRunning: () => boolean) => LanguageSession
}
