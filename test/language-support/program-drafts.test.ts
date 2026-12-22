import type { LanguageDefinition } from '../../src/language-support/definition'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readSharedProgram, sharedProgramUrl } from '../../src/language-support/sharedProgram'
import { useProgramDrafts } from '../../src/language-support/useProgramDrafts'

function language(id: string): LanguageDefinition {
  return {
    id,
    displayName: id,
    editor: { language: id },
    templates: {
      storageKey: `selected-${id}-template`,
      defaultName: 'example',
      sources: { 'example': `${id} example`, 'array-sum': `${id} array`, 'blank': '' },
      categories: [],
    },
    createSession: vi.fn(),
  }
}

const catalog = ['cpp', 'mips', 'javascript'].map(language)
const load = () => useProgramDrafts(catalog)
const home = new URL('/StructViz/?theme=light#editor', location.origin).href

function visit(url: string) {
  history.replaceState({ unrelated: 'state' }, '', url)
}

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  visit(home)
})
afterEach(() => vi.restoreAllMocks())

describe('personal drafts', () => {
  it.each(['', 'const café = "🦊";\n'])('migrates %j before resolving the language of a link', (code) => {
    localStorage.setItem('selected-language', 'javascript')
    localStorage.setItem('code', code)
    visit(sharedProgramUrl(home, 'int x;', 'cpp'))
    const linked = load()
    expect(linked.language.value).toBe('cpp')
    expect(linked.code.value).toBe('int x;')
    expect(localStorage.getItem('selected-language')).toBe('javascript')
    expect(localStorage.getItem('code')).toBeNull()
    visit(home)
    const fresh = load()
    expect(fresh.language.value).toBe('javascript')
    expect(fresh.code.value).toBe(code)
    fresh.language.value = 'cpp'
    expect(fresh.code.value).toBe('cpp example')
  })

  it('keeps the new draft when an old buffer also exists and never migrates that buffer to another language', () => {
    localStorage.setItem('code', 'old')
    localStorage.setItem('draft:cpp', 'new')
    const page = load()
    expect(page.code.value).toBe('new')
    page.language.value = 'javascript'
    expect(load().code.value).toBe('javascript example')
  })

  it('resolves renamed MIPS preferences and falls back from removed templates and languages', () => {
    localStorage.setItem('selected-language', 'mips-spim')
    localStorage.setItem('selected-mips-template', 'array-sum-spim')
    expect(load().code.value).toBe('mips array')
    localStorage.setItem('selected-language', 'missing')
    localStorage.setItem('selected-cpp-template', 'constructor')
    expect(load().code.value).toBe('cpp example')
  })

  it('loads the last selected example when there is no draft, even if its source is empty', () => {
    const page = load()
    page.select({ kind: 'template', name: 'blank' })
    page.language.value = 'javascript'
    page.language.value = 'cpp'
    expect(page.code.value).toBe('')
    expect(page.program.value.source).toEqual({ kind: 'template', name: 'blank' })
    page.code.value = 'from blank'
    expect(load().code.value).toBe('from blank')
  })

  it('keeps changes in memory when storage fills up and retries on the next edit', () => {
    const page = load()
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => {
      throw new DOMException('Full', 'QuotaExceededError')
    })
    page.code.value = 'pending'
    expect(page.saveError.value).toBeTruthy()
    page.language.value = 'mips'
    page.language.value = 'cpp'
    expect(page.code.value).toBe('pending')
    page.code.value = 'saved'
    expect(page.saveError.value).toBeNull()
    expect(load().code.value).toBe('saved')
    expect(write).toHaveBeenCalledWith('draft:cpp', 'saved')
  })

  it('keeps the original language attached to a legacy buffer if migration runs out of space', () => {
    localStorage.setItem('code', 'still mine')
    localStorage.setItem('selected-language', 'javascript')
    vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => {
      throw new DOMException('Full', 'QuotaExceededError')
    })
    const page = load()
    expect(page.code.value).toBe('still mine')
    page.language.value = 'cpp'
    expect(localStorage.getItem('code')).toBe('still mine')
    visit(home)
    const fresh = load()
    fresh.language.value = 'javascript'
    expect(fresh.code.value).toBe('still mine')
    fresh.language.value = 'cpp'
    expect(fresh.code.value).toBe('cpp example')
  })

  it('allows switching and editing in memory when both storage areas are blocked', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('Blocked', 'SecurityError')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Blocked', 'SecurityError')
    })
    visit(sharedProgramUrl(home, 'external', 'cpp'))
    const page = load()
    page.code.value = 'shared edit'
    page.language.value = 'mips'
    page.code.value = 'temporary'
    page.language.value = 'cpp'
    expect(page.code.value).toBe('cpp example')
    page.select({ kind: 'shared' })
    expect(page.code.value).toBe('shared edit')
    page.language.value = 'mips'
    expect(page.code.value).toBe('temporary')
    expect(page.saveError.value).toBeTruthy()
  })
})

describe('shared documents', () => {
  it('uses the saved language for old links and isolates an intentionally empty shared edit', () => {
    localStorage.setItem('selected-language', 'javascript')
    localStorage.setItem('code', 'personal')
    const url = new URL(sharedProgramUrl(home, 'legacy share', 'cpp'))
    url.searchParams.delete('language')
    visit(url.href)
    const page = load()
    expect(page.language.value).toBe('javascript')
    expect(page.code.value).toBe('legacy share')
    page.code.value = ''
    expect(location.href).toBe(home)
    expect(history.state.unrelated).toBe('state')
    const reloaded = load()
    expect(reloaded.code.value).toBe('')
    reloaded.select({ kind: 'draft' })
    expect(reloaded.code.value).toBe('personal')
    reloaded.select({ kind: 'shared' })
    expect(reloaded.code.value).toBe('')
  })

  it('returns to the personal draft on language switches and keeps edits to a share in its own history entry', () => {
    localStorage.setItem('draft:cpp', 'mine')
    visit(sharedProgramUrl(home, 'link one', 'cpp'))
    const page = load()
    page.code.value = 'edited one'
    page.language.value = 'mips'
    expect(page.hasShared.value).toBe(false)
    page.language.value = 'cpp'
    expect(page.code.value).toBe('mine')
    expect(page.hasShared.value).toBe(true)
    page.select({ kind: 'shared' })
    const first = history.state
    const firstKey = page.documentKey.value
    visit(sharedProgramUrl(home, 'link two', 'cpp'))
    const second = load()
    expect(second.code.value).toBe('link two')
    second.code.value = 'edited two'
    const next = history.state
    const nextKey = second.documentKey.value
    expect(nextKey).not.toBe(firstKey)
    history.replaceState(first, '', home)
    second.restoreHistory()
    expect(second.documentKey.value).toBe(firstKey)
    expect(second.code.value).toBe('edited one')
    second.code.value = 'revisited one'
    history.replaceState(next, '', home)
    second.restoreHistory()
    expect(second.documentKey.value).toBe(nextKey)
    expect(second.code.value).toBe('edited two')
    history.replaceState(first, '', home)
    expect(load().code.value).toBe('revisited one')
    visit(home)
    expect(load().code.value).toBe('mine')
  })

  it('treats a link as a snapshot for its recipient while the sender keeps editing the draft', () => {
    const sender = load()
    sender.code.value = 'before'
    const url = sender.share()
    expect(load().program.value.source.kind).toBe('draft')
    sender.code.value = 'after'
    expect(location.href).toBe(home)
    expect(load().code.value).toBe('after')
    visit(url)
    const receiver = load()
    expect(receiver.code.value).toBe('before')
    receiver.code.value = 'new copy'
    const copy = receiver.share()
    expect(readSharedProgram(new URL(copy).searchParams, ['cpp'])).toEqual({ language: 'cpp', code: 'new copy' })
    receiver.select({ kind: 'draft' })
    expect(location.href).toBe(home)
    expect(load().code.value).toBe('after')
  })

  it('falls back to the draft if the shared session has expired', () => {
    localStorage.setItem('draft:cpp', 'saved')
    visit(sharedProgramUrl(home, 'shared', 'cpp'))
    load().code.value = 'private edit'
    sessionStorage.clear()
    expect(load().code.value).toBe('saved')
  })
})
