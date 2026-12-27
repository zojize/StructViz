import type { LanguageDefinition } from './definition'
import { computed, shallowReactive, shallowRef } from 'vue'
import { createDraftStorage } from './draftStorage'
import { readSharedProgram, sharedProgramUrl } from './sharedProgram'

export type ProgramSource = { kind: 'template', name: string } | { kind: 'draft' } | { kind: 'shared' }

interface Program {
  definition: LanguageDefinition
  code: string
  source: ProgramSource
}

interface SharedCopy extends Program {
  key: string
}

interface ProgramHistory {
  localLanguage?: string
  template?: string
  sharedKey?: string
}

function selectedTemplate(definition: LanguageDefinition, saved: string | null) {
  const { sources, defaultName } = definition.templates
  const name = definition.id === 'mips' && saved === 'array-sum-spim' ? 'array-sum' : saved
  return name && Object.hasOwn(sources, name) ? name : defaultName
}

function draftKey(language: string) {
  return `draft:${language}`
}

export function useProgramDrafts(catalog: readonly LanguageDefinition[]) {
  const find = (id?: string | null) => catalog.find(entry => entry.id === id)
  const { read, save, migrate, saveError } = createDraftStorage()
  const saved = read('selected-language')
  const preferred = find(saved === 'mips-spim' ? 'mips' : saved) ?? catalog[0]
  migrate(draftKey(preferred.id))

  function example(entry: LanguageDefinition, name: string): Program {
    return { definition: entry, source: { kind: 'template', name }, code: entry.templates.sources[name] }
  }

  function personal(entry: LanguageDefinition, preview?: string): Program {
    if (preview && Object.hasOwn(entry.templates.sources, preview))
      return example(entry, preview)
    const code = read(draftKey(entry.id))
    if (code !== null)
      return { definition: entry, source: { kind: 'draft' }, code }
    return example(entry, selectedTemplate(entry, read(entry.templates.storageKey)))
  }

  // History identifies the document in this tab. Only the small key goes
  // into history, so editing a shared copy needs no per-keystroke navigation.
  let state: ProgramHistory = history.state?.structViz ?? {}
  const params = new URLSearchParams(location.search)
  const incoming = readSharedProgram(params, catalog.map(entry => entry.id))
  const invalidLink = params.has('code') && !incoming

  function storedCopy(key?: string): SharedCopy | undefined {
    if (!key)
      return
    try {
      const cached = JSON.parse(read(key, true) ?? 'null')
      const entry = find(cached?.language)
      if (entry && typeof cached.code === 'string')
        return { key, definition: entry, source: { kind: 'shared' }, code: cached.code }
    }
    catch {
      // A missing or corrupt tab copy must not prevent loading the draft.
    }
  }

  // A URL copied from a personal draft still belongs to the sender's draft
  // on reload. Recipients have a fresh history entry with no localLanguage.
  const shared = shallowRef<SharedCopy | undefined>(incoming && !state.localLanguage
    ? {
        key: state.sharedKey ?? `shared:${crypto.randomUUID?.() ?? Date.now()}`,
        definition: find(incoming.language) ?? preferred,
        source: { kind: 'shared' },
        code: incoming.code,
      }
    : storedCopy(state.sharedKey))

  function activeProgram() {
    const program = shared.value && !state.localLanguage
      ? shared.value
      : personal(find(state.localLanguage) ?? preferred, state.template)
    return shallowReactive<Program>(program)
  }

  // Switching replaces the program. Typing only updates the open one.
  const current = shallowRef(activeProgram())
  const definition = computed(() => current.value.definition)
  const source = computed(() => current.value.source)
  const isShared = computed(() => source.value.kind === 'shared')
  const hasShared = computed(() => !isShared.value && shared.value?.definition === definition.value)
  const hasDraft = computed(() => source.value.kind !== 'draft' && read(draftKey(definition.value.id)) !== null)
  const documentKey = computed(() => {
    if (isShared.value && shared.value)
      return shared.value.key
    const key = draftKey(definition.value.id)
    return source.value.kind === 'template' ? `preview:${key}` : key
  })

  function saveShared() {
    const copy = shared.value
    if (copy)
      save(copy.key, JSON.stringify({ language: copy.definition.id, code: copy.code }), true)
  }

  // Some browsers traverse entries with the same cleaned URL without
  // recreating the page. Restore the entry without writing it back.
  function restoreHistory() {
    const next: ProgramHistory = history.state?.structViz ?? {}
    if (state.sharedKey === next.sharedKey && state.localLanguage === next.localLanguage && state.template === next.template)
      return
    state = next
    shared.value = storedCopy(next.sharedKey)
    current.value = activeProgram()
  }

  function replaceUrl(url: URL) {
    state = {
      localLanguage: isShared.value ? undefined : definition.value.id,
      template: source.value.kind === 'template' ? source.value.name : undefined,
      sharedKey: shared.value?.key,
    }
    history.replaceState({ ...history.state, structViz: state }, '', url)
  }

  function leaveSnapshot() {
    const url = new URL(location.href)
    if (url.searchParams.has('code')) {
      url.searchParams.delete('code')
      url.searchParams.delete('language')
    }
    replaceUrl(url)
  }

  function open(program: Program) {
    if (isShared.value)
      saveShared()
    current.value = shallowReactive(program)
    if (!isShared.value)
      save('selected-language', definition.value.id)
    leaveSnapshot()
  }

  const language = computed({
    get: () => definition.value.id,
    set: (id: string) => {
      const entry = find(id)
      if (entry && entry !== definition.value)
        open(personal(entry))
    },
  })

  const code = computed({
    get: () => current.value.code,
    set: (text: string) => {
      if (text === current.value.code)
        return
      current.value.code = text
      if (isShared.value) {
        saveShared()
      }
      else {
        if (source.value.kind === 'template')
          current.value.source = { kind: 'draft' }
        save(draftKey(definition.value.id), text)
      }
      if (state.template || new URLSearchParams(location.search).has('code'))
        leaveSnapshot()
    },
  })

  function select(program: ProgramSource) {
    const entry = definition.value
    switch (program.kind) {
      case 'draft':
        open(personal(entry))
        break
      case 'shared':
        if (shared.value?.definition === entry)
          open(shared.value)
        break
      case 'template':
        if (Object.hasOwn(entry.templates.sources, program.name)) {
          save(entry.templates.storageKey, program.name)
          open(example(entry, program.name))
        }
    }
  }

  function share() {
    const url = sharedProgramUrl(location.href, code.value, language.value)
    replaceUrl(new URL(url))
    return url
  }

  return {
    language,
    definition,
    code,
    documentKey,
    program: current,
    select,
    hasDraft,
    hasShared,
    share,
    invalidLink,
    restoreHistory,
    saveError,
  }
}
