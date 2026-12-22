import type { TemplateCatalog } from '~/language-support/definition'

const files = import.meta.glob('./*.s', { eager: true, import: 'default', query: '?raw' })

export const templates: TemplateCatalog = {
  storageKey: 'selected-mips-template',
  defaultName: 'sum-1-to-n',
  sources: Object.fromEntries(Object.entries(files).map(([path, code]) => [path.slice(2, -2), code as string])),
  categories: [
    { title: 'Basics', match: n => n === 'sum-1-to-n' },
    { title: 'Arrays & loops', match: n => n === 'array-sum' || n === 'bubble-sort' || n === 'max-of-array' },
    { title: 'Recursion & stack', match: n => n === 'factorial' || n === 'fibonacci' },
    { title: 'Strings', match: n => n === 'string-reverse' },
  ],
}
