import type { Component } from 'vue'
import type { HoverHighlight } from '~/composables/useHoverHighlight'
import type { AdapterHandle, AdapterState } from '~/language-support/contract/adapter'
import { mount } from '@vue/test-utils'
import { h, reactive, shallowRef } from 'vue'
import { provideHoverHighlight } from '~/composables/useHoverHighlight'
import { emptyEffects } from '~/language-support/effects'
import { provideAdapterRegistry } from '~/language-support/injection'

export function mountWithAdapter(
  component: Component,
  lenses: Partial<Pick<AdapterHandle, 'memory' | 'registers' | 'disassembly'>>,
) {
  const state = reactive<AdapterState>({ halted: false, pc: null, currentLocation: null, stdout: '', error: null })
  const lastStep = shallowRef(emptyEffects())
  const adapter: AdapterHandle = {
    id: 'test',
    contractVersion: 3,
    state,
    lastStep,
    version: shallowRef(0),
    recentEvents: shallowRef([]),
    source: null,
    memory: null,
    registers: null,
    disassembly: null,
    symbols: null,
    values: null,
    ...lenses,
    init: () => {},
    step: () => ({ done: false, hitBreakpoint: false }),
    reset: () => {},
    dispose: () => {},
  }
  let hover!: HoverHighlight
  const wrapper = mount({
    setup() {
      provideAdapterRegistry(shallowRef(adapter))
      hover = provideHoverHighlight()
      return () => h(component)
    },
  }, { attachTo: document.body })
  return { wrapper, hover, state, lastStep }
}
