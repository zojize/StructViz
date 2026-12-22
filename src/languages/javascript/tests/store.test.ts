import type { AdapterHandle } from '~/language-support/contract/adapter'
import { beforeAll, describe, expect, it } from 'vitest'
import { computed, effectScope, nextTick, shallowRef } from 'vue'
import { usePointerGraph } from '~/composables/usePointerGraph'
import { useJsAdapter } from '../adapter'
import { getJsParser } from './runtime/harness'

let parser: Awaited<ReturnType<typeof getJsParser>>
beforeAll(async () => {
  parser = await getJsParser()
})
function setup(source: string) {
  const scope = effectScope()
  const code = shallowRef(source)
  const tree = shallowRef(parser.parse(source)!)
  const adapter = scope.run(() => useJsAdapter(code, tree))!
  adapter.init()
  return {
    adapter,
    code,
    dispose() {
      adapter.dispose()
      scope.stop()
      tree.value.delete()
    },
  }
}
function until(adapter: AdapterHandle, predicate: () => boolean) {
  for (let i = 0; i < 2000 && !adapter.state.halted && !predicate(); i++) adapter.step()
  expect(adapter.state.error).toBeNull()
  expect(predicate()).toBe(true)
}
const loc = (key: string) => ({ key, address: null })

describe('live scope and object inspection', () => {
  it('keeps shadowed block bindings distinct, including write identity and source ranges', () => {
    const h = setup('let label = "outer";\n{\n let label = "inner";\n label = "changed";\n}\nconsole.log(label);')
    try {
      const values = h.adapter.values!
      until(h.adapter, () => values.roots().filter(n => n.varName === 'label').length === 2)
      const [inner, outer] = values.roots().filter(n => n.varName === 'label')
      expect(inner.loc.key).not.toBe(outer.loc.key)
      expect(values.scopes!().filter(s => s.bindings.some(b => b.varName === 'label'))).toHaveLength(2)
      expect(h.adapter.source!.occurrences(inner.loc).map(r => r.startLine)).toEqual([3, 4])
      expect(h.adapter.source!.occurrences(outer.loc).map(r => r.startLine)).toEqual([1, 6])
      h.adapter.step()
      expect(values.at(inner.loc)?.display).toBe('\'changed\'')
      expect(h.adapter.lastStep.value.writes).toContainEqual({ kind: 'value', loc: inner.loc, path: [] })
      until(h.adapter, () => h.adapter.state.halted)
      expect(values.at(inner.loc)).toBeNull()
      expect(values.at(outer.loc)?.display).toBe('\'outer\'')
    }
    finally { h.dispose() }
  })

  it('reports separate recursive frames and clears returned bindings', () => {
    const h = setup('function visit(n) { let item = { value: n }; if (n > 0) visit(n - 1); return item; }\nconst result = visit(2);')
    try {
      const values = h.adapter.values!
      until(h.adapter, () => values.scopes!().filter(s => s.label.startsWith('visit')).length === 3)
      const groups = values.scopes!().filter(s => s.label.startsWith('visit'))
      expect(new Set(groups.map(s => s.key)).size).toBe(3)
      expect(groups.map(s => s.kind)).toEqual(['local', 'caller', 'caller'])
      const param = groups[0].bindings.find(b => b.label === 'n')!
      expect(h.adapter.source!.occurrences(param.loc).length).toBeGreaterThan(1)
      until(h.adapter, () => h.adapter.state.halted)
      expect(values.at(param.loc)).toBeNull()
      expect(values.scopes!().map(s => s.label)).toEqual(['Module'])
    }
    finally { h.dispose() }
  })

  it('constructs real class instances and preserves a shared dictionary through constructor yields', () => {
    const h = setup('class Node { constructor(value, next, meta) { this.value = value; this.next = next; this.meta = meta; } }\nconst meta = { label: "shared" };\nconst tail = new Node(7, null, meta);\nconst head = new Node(7, tail, meta);\nhead.next.next = head;')
    try {
      const values = h.adapter.values!
      until(h.adapter, () => values.scopes!().some(s => s.label.includes('constructor')))
      expect(values.roots().some(n => n.varName === 'this')).toBe(true)
      until(h.adapter, () => h.adapter.state.halted)
      const objects = values.roots().filter(n => n.scope === 'heap')
      expect(objects).toHaveLength(3)
      expect(objects.map(n => n.displayHint?.container)).toEqual(['mapping', 'instance', 'instance'])
      expect(objects.slice(1).map(n => n.typeLabel)).toEqual(['Node', 'Node'])
      expect(values.referrersOf(objects[0].loc).map(n => n.label)).toEqual(['meta', 'meta', 'meta'])
      const tail = values.at(loc('f0:tail'))!.pointer!.targetRoot!
      const head = values.at(loc('f0:head'))!.pointer!.targetRoot!
      expect(tail.children().find(n => n.label === 'next')!.pointer!.targetRoot).toBe(head)
      expect(head.children().find(n => n.label === 'next')!.pointer!.targetRoot).toBe(tail)
      expect([...tail.descendants()]).toHaveLength(3)
    }
    finally { h.dispose() }
  })

  it('keeps alias binding identity when rebinding and removes collected objects', () => {
    const h = setup('let original = { value: 1 };\nlet alias = original;\nalias = { value: 1 };\noriginal = null;')
    try {
      const values = h.adapter.values!
      until(h.adapter, () => !!values.at(loc('f0:alias')))
      const aliasLoc = values.at(loc('f0:alias'))!.loc
      const oldTarget = values.at(aliasLoc)!.pointer!.target
      h.adapter.step()
      expect(values.at(aliasLoc)!.pointer!.target.key).not.toBe(oldTarget.key)
      until(h.adapter, () => h.adapter.state.halted)
      expect(values.at(oldTarget)).toBeNull()
      expect(values.at(loc('f0:original'))!.pointer!.isNull).toBe(true)
      expect(values.roots().filter(n => n.scope === 'heap')).toHaveLength(1)
    }
    finally { h.dispose() }
  })

  it('renders every reference in shared graphs, disconnected cycles, and self-referencing arrays', () => {
    const h = setup('const shared = {}; const a = { next: shared }; const b = { next: shared }; const cycle = {}; cycle.self = cycle; const list = []; list.push(list);')
    try {
      until(h.adapter, () => h.adapter.state.halted)
      const values = h.adapter.values!
      const graph = usePointerGraph(() => values).value
      const edges = [...graph.extraEdges, ...graph.trees.flatMap(tree => [...tree.edges, ...tree.cycleEdges])]
      expect(edges.map(edge => edge.fromField.key).sort()).toEqual(values.pointers().map(edge => edge.from.loc.key).sort())
    }
    finally { h.dispose() }
  })

  it('constructs empty classes and honors object versus primitive constructor returns', () => {
    const h = setup('class Empty {} class Box { constructor(value) { this.value = value; return 12; } } class Other { constructor() { return { ok: true }; } } const empty = new Empty(); const box = new Box({ n: 2 }); const other = new Other();')
    try {
      until(h.adapter, () => h.adapter.state.halted)
      const values = h.adapter.values!
      expect(values.at(loc('f0:empty'))!.pointer!.targetRoot!.typeLabel).toBe('Empty')
      const box = values.at(loc('f0:box'))!.pointer!.targetRoot!
      expect(box.typeLabel).toBe('Box')
      expect(box.children()[0].pointer!.targetRoot!.children()[0].display).toBe('2')
      expect(values.at(loc('f0:other'))!.pointer!.targetRoot!.typeLabel).toBe('Object')
      expect(values.roots().filter(node => node.scope === 'heap')).toHaveLength(4)
    }
    finally { h.dispose() }
  })
})

describe('explicit scope stack capability', () => {
  it('keeps global visibility, call nesting and lexical layers separate through escape and return', () => {
    const h = setup(`const shared = { count: 0 };
let result = null;
function inner(obj) { obj.count = 2; }
function outer(obj) {
  let alias = obj;
  {
    const alias = { note: "saved" };
    inner(obj);
    result = alias;
  }
  return obj;
}
{
  const marker = "module";
  outer(shared);
}
console.log(result.note);`)
    try {
      const values = h.adapter.values!
      const stack = computed(() => values.scopeStack!())
      const initial = stack.value
      expect(initial.frames).toHaveLength(1)
      expect(initial.frames[0].scopes).toEqual([])
      expect(initial.activeFrameKey).toBe(initial.frames[0].key)
      expect(initial.activeScopeKey).toBe(initial.global.key)
      until(h.adapter, () => stack.value.frames.length === 3)
      const nested = stack.value
      expect(nested.frames.map(frame => frame.label.split('(')[0])).toEqual(['Module', 'outer', 'inner'])
      expect(nested.frames.map(frame => frame.scopes.length)).toEqual([1, 2, 1])
      expect(nested.global.bindings.map(binding => binding.label)).toEqual(['shared', 'result'])
      expect(nested.frames[0].scopes[0].bindings.map(binding => binding.label)).toEqual(['marker'])
      expect(nested.frames[1].scopes[0].bindings.map(binding => binding.label)).toEqual(['alias', 'obj'])
      expect(nested.frames[1].scopes[1].bindings.map(binding => binding.label)).toEqual(['alias'])
      expect(nested.frames[2].scopes[0].bindings.map(binding => binding.label)).toEqual(['obj'])
      expect(nested.activeFrameKey).toBe(nested.frames[2].key)
      expect(nested.activeScopeKey).toBe(nested.frames[2].scopes[0].key)
      expect(values.scopes!()).toContain(nested.global)
      const sharedTarget = nested.global.bindings[0].pointer!.targetRoot!
      expect(nested.frames[1].scopes[0].bindings.find(binding => binding.label === 'obj')!.pointer!.targetRoot).toBe(sharedTarget)
      expect(nested.frames[2].scopes[0].bindings[0].pointer!.targetRoot).toBe(sharedTarget)
      const blockKey = nested.frames[1].scopes[1].key
      const blockAlias = nested.frames[1].scopes[1].bindings[0]
      const escapedObject = blockAlias.pointer!.targetRoot!
      until(h.adapter, () => stack.value.frames.length === 2 && !stack.value.global.bindings.find(binding => binding.label === 'result')!.pointer!.isNull)
      expect(stack.value.activeScopeKey).toBe(blockKey)
      expect(stack.value.global.bindings.find(binding => binding.label === 'result')!.pointer!.targetRoot!.loc).toEqual(escapedObject.loc)
      until(h.adapter, () => stack.value.frames.length === 1)
      expect(stack.value.activeScopeKey).toBe(stack.value.frames[0].scopes[0].key)
      expect(values.at(blockAlias.loc)).toBeNull()
      expect(values.at(escapedObject.loc)).not.toBeNull()
      until(h.adapter, () => h.adapter.state.halted)
      expect(stack.value.frames).toHaveLength(1)
      expect(stack.value.frames[0].scopes).toEqual([])
      expect(stack.value.global.bindings).toHaveLength(2)
      expect(stack.value.activeFrameKey).toBeNull()
      expect(stack.value.activeScopeKey).toBeNull()
      h.adapter.reset()
      expect(stack.value.global.bindings).toEqual([])
      expect(stack.value.activeFrameKey).toBeNull()
      expect(stack.value.activeScopeKey).toBeNull()
    }
    finally { h.dispose() }
  })

  it('gives recursive calls distinct ordered frames while preserving empty live blocks', () => {
    const h = setup('function visit(n) { { if (n > 0) visit(n - 1); console.log(n); } } visit(2);')
    try {
      const stack = () => h.adapter.values!.scopeStack!()
      until(h.adapter, () => stack().frames.length === 4)
      const nested = stack()
      expect(new Set(nested.frames.map(frame => frame.key)).size).toBe(4)
      expect(nested.frames.slice(1).map(frame => frame.scopes[0].bindings[0].display)).toEqual(['2', '1', '0'])
      expect(nested.frames.slice(1).every(frame => frame.scopes.length === 2 && frame.scopes[1].bindings.length === 0)).toBe(true)
      expect(nested.activeScopeKey).toBe(nested.frames[3].scopes[1].key)
      expect(nested.activeFrameKey).toBe(nested.frames[3].key)
      expect(new Set(nested.frames.flatMap(frame => frame.scopes.map(scope => scope.key))).size).toBe(6)
      until(h.adapter, () => h.adapter.state.halted)
      expect(stack().frames).toHaveLength(1)
    }
    finally { h.dispose() }
  })

  it('keeps caller module-block bindings out of a function’s global environment', () => {
    const h = setup('const label = "global"; function read() { console.log(label); } { const label = "block"; read(); }')
    try {
      until(h.adapter, () => h.adapter.values!.scopeStack!().frames.length === 2)
      const stack = h.adapter.values!.scopeStack!()
      expect(stack.global.bindings.find(binding => binding.label === 'label')!.display).toBe('\'global\'')
      expect(stack.frames[0].scopes[0].bindings.find(binding => binding.label === 'label')!.display).toBe('\'block\'')
      expect(stack.frames[1].scopes[0].bindings).toEqual([])
      expect(h.adapter.state.stdout).toBe('global\n')
      until(h.adapter, () => h.adapter.state.halted)
    }
    finally { h.dispose() }
  })

  it('invalidates the active execution keys on source edits and errors', async () => {
    const edited = setup('const shared = { value: 1 }; function visit(item) { const local = {}; console.log(item); } visit(shared);')
    const failed = setup('function fail() { const retained = {}; missing(); } fail();')
    try {
      const editedValues = edited.adapter.values!
      const editedStack = computed(() => editedValues.scopeStack!())
      until(edited.adapter, () => editedStack.value.frames.length === 2)
      expect(editedValues.roots().filter(node => node.scope === 'heap')).toHaveLength(2)
      const oldLocs = editedValues.roots().map(node => node.loc)
      expect(editedStack.value.activeFrameKey).not.toBeNull()
      edited.code.value = 'const value = 2;'
      await nextTick()
      expect(editedValues.roots()).toEqual([])
      expect(oldLocs.every(loc => editedValues.at(loc) === null)).toBe(true)
      expect(editedStack.value.global.bindings).toEqual([])
      expect(editedStack.value.frames).toHaveLength(1)
      expect(editedStack.value.frames[0].scopes).toEqual([])
      expect(editedStack.value.activeFrameKey).toBeNull()
      expect(editedStack.value.activeScopeKey).toBeNull()
      expect(edited.adapter.recentEvents.value).toEqual([])
      const failedStack = computed(() => failed.adapter.values!.scopeStack!())
      until(failed.adapter, () => failedStack.value.frames.length === 2)
      expect(failedStack.value.activeFrameKey).not.toBeNull()
      failed.adapter.step()
      expect(failed.adapter.state.error).not.toBeNull()
      expect(failedStack.value.frames).toHaveLength(2)
      expect(failedStack.value.activeFrameKey).toBeNull()
      expect(failedStack.value.activeScopeKey).toBeNull()
    }
    finally {
      edited.dispose()
      failed.dispose()
    }
  })
})
