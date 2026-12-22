import { compressToEncodedURIComponent } from 'lz-string'
import { describe, expect, it } from 'vitest'
import { readSharedProgram, sharedProgramUrl } from '../../src/language-support/sharedProgram'

const languages = ['cpp', 'javascript', 'mips']

describe('shared programs', () => {
  it.each(languages)('round-trips %s and Unicode source without relying on browser storage', (language) => {
    const code = '// 🦊\nconst label = "café & tea";'
    const url = new URL(sharedProgramUrl('https://example.com/StructViz/', code, language))
    expect(readSharedProgram(url.searchParams, languages)).toEqual({ code, language })
  })

  it('accepts empty source rather than replacing it with a template', () => {
    const url = new URL(sharedProgramUrl('https://example.com/', '', 'javascript'))
    expect(readSharedProgram(url.searchParams, languages)).toEqual({ code: '', language: 'javascript' })
  })

  it('reads legacy links without language metadata and with extra URI encoding', () => {
    const code = 'const shared = { n: 42 };'
    const payload = compressToEncodedURIComponent(code)
    const params = new URLSearchParams({ code: `%${payload.charCodeAt(0).toString(16)}${payload.slice(1)}` })
    expect(readSharedProgram(params, languages)).toEqual({ code, language: undefined })
  })

  it.each(['', '%', 'garbage', 'not-a-program', '%%%'])('rejects malformed payload %j without throwing', (code) => {
    expect(readSharedProgram(new URLSearchParams({ code }), languages)).toBeNull()
  })

  it('rejects a truncated payload instead of restoring a partial program', () => {
    const code = compressToEncodedURIComponent('const greeting = "hello world";')
    expect(readSharedProgram(new URLSearchParams({ code: code.slice(0, -2) }), languages)).toBeNull()
  })

  it('rejects unknown languages instead of executing source with the wrong interpreter', () => {
    const url = new URL(sharedProgramUrl('https://example.com/', 'print(1)', 'unknown'))
    expect(readSharedProgram(url.searchParams, languages)).toBeNull()
  })
})
