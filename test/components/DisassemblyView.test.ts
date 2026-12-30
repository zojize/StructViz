import { enableAutoUnmount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import DisassemblyView from '~/components/DisassemblyView.vue'
import { mountWithAdapter } from './mountWithAdapter'

enableAutoUnmount(afterEach)

function mountView() {
  const instructions = vi.fn(() => [
    { address: 0x80000000, text: 'nop' },
    { address: 0x80000004, text: 'jr $ra' },
  ])
  const { wrapper, state } = mountWithAdapter(DisassemblyView, {
    disassembly: { window: instructions, at: () => null },
  })
  const host = wrapper.get<HTMLElement>('[data-testid="disassembly-view"]')
  return { host, state, instructions }
}

describe('disassembly view', () => {
  it('shows a labelled, idle pane until execution starts and again after reset', async () => {
    const { host, state, instructions } = mountView()
    expect(host.attributes('role')).toBe('region')
    expect(host.attributes('aria-label')).toBe('Disassembly')
    expect(host.text()).toContain('Step or run to see the instruction stream')
    expect(instructions).not.toHaveBeenCalled()

    state.pc = -0x80000000
    await nextTick()
    expect(instructions).toHaveBeenCalledWith(0x80000000, 12, 12)
    expect(host.get('[aria-current="step"]').text()).toBe('nop')
    expect(host.text()).not.toContain('Step or run')

    state.pc = null
    await nextTick()
    expect(host.find('[aria-current]').exists()).toBe(false)
    expect(host.text()).toContain('Step or run')
  })

  it('centers the new instruction by scrolling only its own pane', async () => {
    const { host, state } = mountView()
    state.pc = 0x80000000
    await nextTick()
    const target = host.findAll<HTMLElement>('div').find(row => row.text() === 'jr $ra')!.element
    Object.defineProperty(host.element, 'clientHeight', { value: 100 })
    Object.defineProperties(target, { offsetTop: { value: 210 }, offsetHeight: { value: 20 } })
    target.scrollIntoView = vi.fn()
    host.element.scrollTop = 40

    state.pc = 0x80000004
    await nextTick()
    expect(host.findAll('[aria-current="step"]').map(row => row.text())).toEqual(['jr $ra'])
    expect(host.element.scrollTop).toBe(170)
    expect(target.scrollIntoView).not.toHaveBeenCalled()
  })
})
