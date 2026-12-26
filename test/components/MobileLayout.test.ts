import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import MobileLayout from '~/components/MobileLayout.vue'

function mountLayout() {
  return mount(MobileLayout, {
    props: { mobileTab: 'code', showDetail: false, hasInspector: true },
    slots: { terminal: '<div data-testid="output">Hello</div>' },
  })
}

describe('mobile layout', () => {
  it('shows one terminal across both tabs only while requested', async () => {
    const layout = mountLayout()
    const output = '[data-testid="output"]'
    expect(layout.find(output).exists()).toBe(false)

    await layout.setProps({ terminalVisible: true })
    const terminal = layout.get(output)
    expect(terminal.isVisible()).toBe(true)
    await layout.setProps({ mobileTab: 'viz' })
    expect(layout.findAll(output)).toHaveLength(1)
    expect(layout.get(output).element).toBe(terminal.element)
    expect(terminal.isVisible()).toBe(true)

    await layout.setProps({ terminalVisible: false })
    expect(layout.find(output).exists()).toBe(false)
  })

  it('links Code and Visualize to their panels and tracks the selected tab', async () => {
    const layout = mountLayout()
    const tabs = layout.get('[role="tablist"]').findAll('[role="tab"]')
    expect(tabs.map(tab => tab.text())).toEqual(['Code', 'Visualize'])
    for (const tab of tabs) {
      const panel = layout.get(`#${tab.attributes('aria-controls')}`)
      expect(panel.attributes('role')).toBe('tabpanel')
      expect(panel.attributes('aria-labelledby')).toBe(tab.attributes('id'))
    }
    expect(tabs.map(tab => tab.attributes('aria-selected'))).toEqual(['true', 'false'])
    expect(tabs.map(tab => tab.attributes('tabindex'))).toEqual(['0', '-1'])

    await tabs[1].trigger('click')
    expect(layout.emitted('update:mobileTab')).toEqual([['viz']])
    await layout.setProps({ mobileTab: 'viz' })
    expect(tabs.map(tab => tab.attributes('aria-selected'))).toEqual(['false', 'true'])
    expect(tabs.map(tab => tab.attributes('tabindex'))).toEqual(['-1', '0'])
  })
})
