import { describe, expect, it } from 'vitest'
import { sectionize } from '../../src/composables/templateSections'

import { templates } from '../../src/languages/cpp/templates'

describe('sectionize', () => {
  const cats = [
    { title: 'A', match: (n: string) => n.startsWith('a-') },
    { title: 'B', match: (n: string) => n.startsWith('b-') },
  ]

  it('groups by category in declared order, names sorted within', () => {
    expect(sectionize(['b-2', 'a-2', 'a-1', 'b-1'], cats)).toEqual([
      { title: 'A', names: ['a-1', 'a-2'] },
      { title: 'B', names: ['b-1', 'b-2'] },
    ])
  })

  it('puts unmatched names in a trailing Other section', () => {
    expect(sectionize(['zed', 'a-1'], cats)).toEqual([
      { title: 'A', names: ['a-1'] },
      { title: 'Other', names: ['zed'] },
    ])
  })

  it('omits empty categories', () => {
    expect(sectionize(['b-1'], cats)).toEqual([{ title: 'B', names: ['b-1'] }])
  })

  it('returns one headerless section when no categories are given', () => {
    expect(sectionize(['x', 'y'], [])).toEqual([{ title: null, names: ['x', 'y'] }])
  })

  it('first matching category wins', () => {
    const overlapping = [
      { title: 'First', match: (n: string) => n.includes('x') },
      { title: 'Second', match: (n: string) => n.startsWith('x') },
    ]
    expect(sectionize(['x-1'], overlapping)).toEqual([{ title: 'First', names: ['x-1'] }])
  })

  it('cpp categories match the existing template roster', () => {
    const sections = sectionize(
      ['array-sum', 'avl-rotations', 'blank', 'bst-insert', 'btree', 'bubble-sort', 'doubly-reverse', 'singly-loop', 'tree-cycle'],
      templates.categories,
    )
    expect(sections.map(s => s.title)).toEqual(['Linked lists', 'Trees', 'Arrays & sorting', 'Other'])
    expect(sections.find(s => s.title === 'Other')!.names).toEqual(['blank'])
  })
})
