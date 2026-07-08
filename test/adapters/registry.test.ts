// test/adapters/registry.test.ts
import type { Ref } from 'vue'
import type { AdapterEvent, AdapterHandle } from '../../src/composables/adapters/types'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { defineComponent, h, ref, shallowRef } from 'vue'
import { provideAdapterRegistry, useActiveAdapter } from '../../src/composables/adapters/registry'

function makeStubAdapter(id: string): AdapterHandle {
  return {
    id,
    contractVersion: 1,
    features: {
      semanticClass: 'byte-addressable',
      byteLevelMemory: true,
      registers: false,
      refcount: false,
      taggedValues: false,
      breakpoints: false,
      sourceLocations: false,
    },
    state: {
      halted: false,
      currentLocation: null,
      stdout: '',
      error: null,
      frames: [],
      allocations: new Map(),
      memoryRegions: [],
      registerNames: [],
      pc: null,
      registerInfo: [],
    },
    version: ref(0) as Readonly<Ref<number>>,
    recentEvents: ref([]) as Readonly<Ref<readonly AdapterEvent[]>>,
    query: {
      readByte: () => null,
      isByteWritten: () => false,
      findAllocation: () => null,
      describeByte: () => null,
      readRegister: () => { throw new Error('no registers') },
      readScalar: () => 0,
    },
    init: () => {},
    step: () => ({ done: false, hitBreakpoint: false }),
    reset: () => {},
    dispose: () => {},
  }
}

describe('adapter registry', () => {
  it('provides the active adapter to descendants', () => {
    const adapter = makeStubAdapter('test')
    const Child = defineComponent({
      setup() {
        const a = useActiveAdapter()
        return () => h('div', { 'data-id': a.value.id })
      },
    })
    const Parent = defineComponent({
      setup() {
        const active = shallowRef<AdapterHandle>(adapter)
        provideAdapterRegistry(active)
        return () => h(Child)
      },
    })
    const wrapper = mount(Parent)
    expect(wrapper.find('[data-id]').attributes('data-id')).toBe('test')
  })

  it('switches active adapter reactively', async () => {
    const a = makeStubAdapter('a')
    const b = makeStubAdapter('b')
    const Child = defineComponent({
      setup() {
        const active = useActiveAdapter()
        return () => h('div', { 'data-id': active.value.id })
      },
    })
    const Parent = defineComponent({
      setup() {
        const active = shallowRef<AdapterHandle>(a)
        provideAdapterRegistry(active)
        return () => h('div', [
          h(Child),
          h('button', { onClick: () => { active.value = b } }, 'switch'),
        ])
      },
    })
    const wrapper = mount(Parent)
    expect(wrapper.find('[data-id]').attributes('data-id')).toBe('a')
    await wrapper.find('button').trigger('click')
    expect(wrapper.find('[data-id]').attributes('data-id')).toBe('b')
  })

  it('throws helpful error when no adapter is provided', () => {
    const Child = defineComponent({
      setup() {
        useActiveAdapter()
        return () => h('div')
      },
    })
    expect(() => mount(Child)).toThrow(/no adapter provided/i)
  })
})
