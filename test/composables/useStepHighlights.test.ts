import type { AdapterHandle } from '~/language-support/contract/adapter'
import type { StepEffects } from '~/language-support/contract/effects'
import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import { defineComponent, h, nextTick, shallowRef } from 'vue'
import { useStepHighlights } from '~/composables/useStepHighlights'
import { provideAdapterRegistry } from '~/language-support/injection'

it('renders complete register effects independently of history and clears after reset', async () => {
  const lastStep = shallowRef<StepEffects>({ reads: [{ kind: 'register', name: '$a0' }], writes: [], changes: [{ kind: 'register', name: '$t0' }] })
  const adapter: AdapterHandle = {
    id: 'test',
    contractVersion: 3,
    source: null,
    lastStep,
    state: { halted: false, pc: null, currentLocation: null, stdout: '', error: null },
    version: shallowRef(0),
    recentEvents: shallowRef([]),
    memory: null,
    registers: null,
    values: null,
    symbols: null,
    disassembly: null,
    init: () => {},
    step: () => ({ done: false, hitBreakpoint: false }),
    dispose: () => {},
    reset: () => { lastStep.value = { reads: [], writes: [], changes: [] } },
  }
  const Child = defineComponent({ setup() {
    const { lastStepRegisters } = useStepHighlights()
    return () => h('div', `${[...lastStepRegisters.value.reads]}|${[...lastStepRegisters.value.writes]}`)
  } })
  const Parent = defineComponent({ setup() {
    provideAdapterRegistry(shallowRef(adapter))
    return () => h(Child)
  } })
  const wrapper = mount(Parent)
  expect(wrapper.text()).toBe('$a0|$t0')
  adapter.reset()
  await nextTick()
  expect(wrapper.text()).toBe('|')
  wrapper.unmount()
})
