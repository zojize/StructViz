import type { TemplateCatalog } from '~/language-support/definition'

const files = import.meta.glob('./*.cpp', { eager: true, import: 'default', query: '?raw' })

export const templates: TemplateCatalog = {
  storageKey: 'selected-template',
  defaultName: 'singly-insertBack',
  sources: Object.fromEntries(Object.entries(files).map(([path, code]) => [path.slice(2, -4), code as string])),
  categories: [
    { title: 'Linked lists', match: n => n.startsWith('singly-') || n.startsWith('doubly-') },
    { title: 'Trees', match: n => n.startsWith('bst-') || n.startsWith('tree-') || n === 'avl-rotations' || n === 'btree' },
    { title: 'Arrays & sorting', match: n => n === 'array-sum' || n === 'bubble-sort' || n.startsWith('matrix-') },
  ],
}
