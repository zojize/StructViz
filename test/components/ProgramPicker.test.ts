import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import ProgramPicker from '~/components/ProgramPicker.vue'

enableAutoUnmount(afterEach)

function mountPicker() {
  const picker = mount(ProgramPicker, {
    attachTo: document.body,
    props: {
      templates: {
        sources: { sum: '', count: '' },
        categories: [{ title: 'Examples', match: () => true }],
        defaultName: 'sum',
        storageKey: 'test',
      },
      source: { kind: 'template', name: 'sum' },
      hasDraft: true,
      hasShared: true,
    },
  })
  const trigger = picker.get('button')
  return { picker, trigger }
}

describe('program picker', () => {
  it('links the trigger to its menu and identifies the current example', async () => {
    const { picker, trigger } = mountPicker()
    expect(trigger.text()).toBe('sum')
    expect(trigger.attributes('type')).toBe('button')
    expect(trigger.attributes('aria-haspopup')).toBe('menu')
    expect(trigger.attributes('aria-expanded')).toBe('false')
    await trigger.trigger('click')
    const menu = picker.get('[role="menu"]')
    expect(menu.attributes('aria-label')).toBe('Programs')
    expect(trigger.attributes('aria-expanded')).toBe('true')
    expect(menu.attributes('id')).toBeTruthy()
    expect(trigger.attributes('aria-controls')).toBe(menu.attributes('id'))
    expect(menu.findAll('[role="menuitem"]').map(item => item.text())).toEqual(['My draft', 'Shared program', 'count', 'sum'])
    expect(menu.get('[aria-current="true"]').text()).toBe('sum')
    for (const item of menu.findAll('[role="menuitem"]')) {
      expect(item.attributes('type')).toBe('button')
      expect(item.attributes('tabindex')).toBe('-1')
    }
  })

  it('wraps with the arrow keys, jumps to either end and returns focus on Escape', async () => {
    const { picker, trigger } = mountPicker()
    trigger.element.focus()
    await trigger.trigger('keydown', { key: 'ArrowUp' })
    const items = picker.get('[role="menu"]').findAll('[role="menuitem"]')
    const first = items[0]
    const last = items.at(-1)!
    expect(document.activeElement).toBe(last.element)
    await last.trigger('keydown', { key: 'ArrowDown' })
    expect(document.activeElement).toBe(first.element)
    await first.trigger('keydown', { key: 'End' })
    expect(document.activeElement).toBe(last.element)
    await last.trigger('keydown', { key: 'Home' })
    expect(document.activeElement).toBe(first.element)
    await first.trigger('keydown', { key: 'ArrowUp' })
    expect(document.activeElement).toBe(last.element)
    await last.trigger('keydown', { key: 'Escape' })
    expect(trigger.attributes('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(trigger.element)
    expect(picker.emitted('select')).toBeUndefined()
  })

  it('starts at the first example when no personal or shared program is available', async () => {
    const { picker, trigger } = mountPicker()
    await picker.setProps({ hasDraft: false, hasShared: false })
    await trigger.trigger('keydown', { key: 'ArrowDown' })
    const menu = picker.get('[role="menu"]')
    expect(menu.findAll('[role="menuitem"]').map(item => item.text())).toEqual(['count', 'sum'])
    expect(document.activeElement).toBe(menu.get('[data-testid="template-count"]').element)
  })

  it('leaves focus outside the picker when Escape arrives after it closes', async () => {
    const { picker, trigger } = mountPicker()
    const outside = document.body.appendChild(document.createElement('button'))
    try {
      trigger.element.focus()
      await trigger.trigger('keydown', { key: 'ArrowDown' })
      outside.focus()
      await picker.trigger('keydown', { key: 'Escape' })
      expect(trigger.attributes('aria-expanded')).toBe('false')
      expect(document.activeElement).toBe(outside)
    }
    finally {
      outside.remove()
    }
  })

  it.each([
    ['My draft', { kind: 'draft' }],
    ['Shared program', { kind: 'shared' }],
    ['count', { kind: 'template', name: 'count' }],
  ])('selects %s and returns focus to the trigger', async (label, source) => {
    const { picker, trigger } = mountPicker()
    await trigger.trigger('click')
    const option = picker.get('[role="menu"]').findAll('[role="menuitem"]').find(button => button.text() === label)!
    await option.trigger('click')
    expect(picker.emitted('select')).toEqual([[source]])
    expect(trigger.attributes('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(trigger.element)
  })
})
