import type { AdapterHandle } from '~/language-support/contract/adapter'
import type { ValueNode } from '~/language-support/contract/values'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { defineComponent, h, shallowRef } from 'vue'
import AddressLink from '~/components/AddressLink.vue'
import DSValue from '~/components/DSValue.vue'
import { usePointerGraph } from '~/composables/usePointerGraph'
import { byteLoc } from '~/language-support/contract/values'
import { provideAdapterRegistry } from '~/language-support/injection'
import { arrowOf } from '~/visualization/values'
import { mountWithAdapter } from '../components/mountWithAdapter'

function object(key: string): ValueNode {
  const node: ValueNode = {
    loc: { key, address: null },
    kind: 'struct',
    label: 'object',
    typeLabel: 'Object',
    size: 0,
    live: true,
    display: '',
    path: [],
    arity: 0,
    get root() { return node },
    children: () => [],
    * descendants() {},
    displayHint: { arrowAnchor: 'center', arrowSize: 75 },
  }
  return node
}

describe('language-neutral display', () => {
  it('allows navigation to a real address zero', async () => {
    const loc = { key: '0', address: 0 }
    const wrapper = mount(AddressLink, { props: { loc } })
    expect(wrapper.text()).toBe('0x000')
    await wrapper.trigger('click')
    expect(wrapper.emitted('navigate')).toEqual([[loc]])
  })
  it('honors explicit nullness for an addressless reference', async () => {
    const wrapper = mount(AddressLink, { props: { loc: { key: 'nil', address: null }, isNull: true } })
    expect(wrapper.text()).toBe('NULL')
    await wrapper.trigger('click')
    expect(wrapper.emitted('navigate')).toBeUndefined()
  })
  it('carries addressless producer display hints into the graph', () => {
    const root = object('#object')
    const graph = usePointerGraph(() => ({ roots: () => [root], at: () => root, pointers: () => [], referrersOf: () => [] }))
    expect(graph.value.nodes.get('#object')?.displayHint).toEqual({ arrowAnchor: 'center', arrowSize: 75 })
  })
  it('places a byte-backed grid cell by index even when earlier slots are absent', () => {
    const cells: ValueNode[] = []
    const grid: ValueNode = {
      ...object('board'),
      loc: byteLoc(0),
      kind: 'array',
      layout: { kind: 'grid', cols: 3 },
      arity: 1,
      get root() { return grid },
      children: () => cells,
    }
    const loc = byteLoc(16)
    cells.push({ ...object('item'), loc, kind: 'int', display: '7', path: [4], root: grid })
    const { wrapper } = mountWithAdapter(() => h(DSValue, { node: grid }), {})
    const { style } = wrapper.get<HTMLElement>(`[data-field-addr="${loc.key}"]`).element
    expect(style.gridColumnStart).toBe('2')
    expect(style.gridRowStart).toBe('2')
    wrapper.unmount()
  })
  it('does not create an arrow for an explicit null pointer', () => {
    const node = { ...object('#binding'), kind: 'pointer' as const, pointer: { target: { key: 'nil', address: null }, raw: null, isNull: true, targetRoot: null } }
    expect(arrowOf(node)).toBeNull()
  })
})

it('renders an object producer statement field highlight through the shared view', () => {
  const root = object('#custom')
  const field: ValueNode = { ...object('#custom.value'), kind: 'int', label: 'value', scalar: { tag: 'int', value: 7 }, display: '7', path: ['value'], root }
  const aggregate: ValueNode = { ...root, arity: 1, children: () => [field] }
  const adapter: AdapterHandle = {
    id: 'custom',
    contractVersion: 3,
    state: { halted: false, pc: null, currentLocation: null, stdout: '', error: null },
    version: shallowRef(0),
    recentEvents: shallowRef([]),
    lastStep: shallowRef({ reads: [], writes: [], changes: [] }),
    memory: null,
    registers: null,
    symbols: null,
    disassembly: null,
    values: { roots: () => [aggregate], at: () => field, pointers: () => [], referrersOf: () => [] },
    source: { current: () => ({ range: null, availability: 'none' }), occurrences: () => [], errorRange: () => null, statement: () => ({ reads: [], writes: [{ kind: 'value', loc: root.loc, path: ['value'] }] }) },
    init: () => {},
    reset: () => {},
    dispose: () => {},
    step: () => ({ done: false, hitBreakpoint: false }),
  }
  const Parent = defineComponent({ setup() {
    provideAdapterRegistry(shallowRef(adapter))
    return () => h(DSValue, { node: aggregate })
  } })
  const wrapper = mount(Parent)
  expect(wrapper.get('[data-field-addr="#custom.value"]').classes()).toContain('bg-blue-500/10')
  wrapper.unmount()
})
