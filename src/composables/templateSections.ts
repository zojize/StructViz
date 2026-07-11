// Display grouping for the template picker, per language. A category's
// `match` is tested in declared order; the first match wins; anything
// unmatched lands in a trailing 'Other'. `sectionize([], …)`-style flat
// rendering (single headerless section) happens when a language declares
// no categories. Matchers use filename-prefix conventions so templates
// added later slot in without touching this table.

export interface TemplateCategory {
  title: string
  match: (name: string) => boolean
}

export interface TemplateSection {
  title: string | null
  names: string[]
}

export function sectionize(
  names: readonly string[],
  categories: readonly TemplateCategory[],
): TemplateSection[] {
  if (categories.length === 0)
    return [{ title: null, names: [...names] }]
  const remaining = new Set(names)
  const sections: TemplateSection[] = []
  for (const { title, match } of categories) {
    const matched = [...remaining].filter(match).sort()
    for (const n of matched)
      remaining.delete(n)
    if (matched.length > 0)
      sections.push({ title, names: matched })
  }
  const other = [...remaining].sort()
  if (other.length > 0)
    sections.push({ title: 'Other', names: other })
  return sections
}

export const TEMPLATE_CATEGORIES: Record<'cpp' | 'mips' | 'javascript', readonly TemplateCategory[]> = {
  cpp: [
    { title: 'Linked lists', match: n => n.startsWith('singly-') || n.startsWith('doubly-') },
    { title: 'Trees', match: n => n.startsWith('bst-') || n.startsWith('tree-') || n === 'avl-rotations' || n === 'btree' },
    { title: 'Arrays & sorting', match: n => n === 'array-sum' || n === 'bubble-sort' || n.startsWith('matrix-') },
  ],
  javascript: [
    { title: 'Linked lists', match: n => n.startsWith('singly-') || n.startsWith('doubly-') || n === 'linked-list' },
    { title: 'Trees', match: n => n.startsWith('bst-') || n === 'tree' },
    { title: 'Arrays & sorting', match: n => n === 'bubble-sort' || n === 'two-sum' || n === 'stack-queue' },
    { title: 'Matrices & grids', match: n => n.startsWith('matrix-') || n === 'board-walk' },
    { title: 'Objects & GC', match: n => n === 'objects-and-arrays' || n === 'gc-demo' },
  ],
  mips: [
    { title: 'Basics', match: n => n === 'sum-1-to-n' },
    { title: 'Arrays & loops', match: n => n === 'array-sum' || n === 'bubble-sort' || n === 'max-of-array' },
    { title: 'Recursion & stack', match: n => n === 'factorial' || n === 'fibonacci' },
    { title: 'Strings', match: n => n === 'string-reverse' },
  ],
}
