import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const root = path.resolve('src')
function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const name = path.join(dir, entry.name)
    if (entry.isDirectory())
      return entry.name === 'tests' ? [] : files(name)
    return /\.(?:ts|vue)$/.test(name) ? [name] : []
  })
}

describe('language module dependencies', () => {
  it('keeps shared consumers independent of language implementations and parser types', () => {
    const violations: string[] = []
    for (const file of files(root)) {
      const relative = path.relative(root, file).replaceAll(path.sep, '/')
      const language = /^languages\/([^/]+)\//.exec(relative)?.[1]
      const ui = /^(?:components|composables|pages)\//.test(relative)
      const contract = relative.startsWith('language-support/contract/')
      for (const match of readFileSync(file, 'utf8').matchAll(/(?:from|import\s*\()\s*['"]([^'"]+)['"]/g)) {
        const specifier = match[1]
        const destination = specifier.startsWith('~/')
          ? path.join(root, specifier.slice(2))
          : specifier.startsWith('.') ? path.resolve(path.dirname(file), specifier) : specifier
        const target = path.relative(root, destination).replaceAll(path.sep, '/')
        const targetLanguage = /^languages\/([^/]+)(?:\/|$)/.exec(target)?.[1]
        if (targetLanguage && (!language ? relative !== 'language-support/catalog.ts' : language !== targetLanguage))
          violations.push(`${relative} imports ${specifier}`)
        if ((ui || contract) && /web-tree-sitter/.test(specifier))
          violations.push(`${relative} imports parser types`)
        if (contract && /^(?:components|composables|visualization)\//.test(target))
          violations.push(`${relative} depends on a consumer: ${specifier}`)
      }
    }
    expect(violations).toEqual([])
  })
})
