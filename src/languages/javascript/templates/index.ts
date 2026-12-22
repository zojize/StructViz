import type { TemplateCatalog } from '~/language-support/definition'

const files = import.meta.glob('./*.js', { eager: true, import: 'default', query: '?raw' })

export const templates: TemplateCatalog = {
  storageKey: 'selected-js-template',
  defaultName: 'linked-list',
  sources: Object.fromEntries(Object.entries(files).map(([path, code]) => [path.slice(2, -3), code as string])),
  categories: [
    { title: 'Linked lists', match: n => n.startsWith('singly-') || n.startsWith('doubly-') || n === 'linked-list' },
    { title: 'Trees', match: n => n.startsWith('bst-') || n === 'tree' },
    { title: 'Arrays & sorting', match: n => n === 'bubble-sort' || n === 'two-sum' || n === 'stack-queue' },
    { title: 'Matrices & grids', match: n => n.startsWith('matrix-') || n === 'board-walk' },
    { title: 'Objects & GC', match: n => n === 'objects-and-arrays' || n === 'gc-demo' || n === 'scope-and-objects' || n === 'scope-layers' },
  ],
}
