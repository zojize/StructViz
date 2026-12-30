import { enableAutoUnmount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import { nextTick, reactive } from 'vue'
import RegisterPanel from '~/components/MemoryMap/RegisterPanel.vue'
import { byteLoc } from '~/language-support/contract/values'
import { emptyEffects } from '~/language-support/effects'
import { mountWithAdapter } from './mountWithAdapter'

enableAutoUnmount(afterEach)

function mountPanel() {
  const values = reactive<Record<string, number>>({ $sp: -0x80000000, $s0: 0x80000010, $t0: 0, $t1: 0, $t2: 0 })
  const { wrapper, hover, lastStep } = mountWithAdapter(RegisterPanel, {
    registers: {
      info: Object.keys(values).map(name => ({ name, group: 'special', purpose: name })),
      read: name => values[name],
    },
    memory: {
      regions: [{ id: 'stack', label: 'Stack', base: 0x80000000, size: 16 }],
      readByte: () => null,
      isByteWritten: () => false,
      isByteDead: () => false,
      endianness: 'le',
      currentEndianness: 'le',
    },
  })
  const panel = wrapper.getComponent(RegisterPanel)
  const row = (name: string) => panel.get(`[data-testid="register-row-${name}"]`)
  return { panel, row, hover, lastStep, values }
}

describe('register panel', () => {
  it('offers a memory jump only for a nonzero register inside a region', async () => {
    const { panel, row } = mountPanel()
    const sp = row('$sp')
    const jump = sp.get('button')
    expect(jump.attributes('type')).toBe('button')
    expect(jump.text()).toBe('0x80000000')
    expect(jump.attributes('aria-label')).toBe('Jump to 0x80000000 in memory')
    expect(jump.attributes('data-anchor-edge')).toBe('left')
    expect(row('$s0').find('button').exists()).toBe(false)
    expect(row('$t0').find('button').exists()).toBe(false)
    await row('$s0').trigger('click')
    expect(panel.emitted('jumpTo')).toBeUndefined()
    await jump.trigger('click')
    expect(panel.emitted('jumpTo')).toEqual([[0x80000000]])
    await sp.get('td').trigger('click')
    expect(panel.emitted('jumpTo')).toEqual([[0x80000000], [0x80000000]])
  })

  it('previews the same memory arrow on keyboard focus and pointer hover', async () => {
    const { row, hover } = mountPanel()
    const sp = row('$sp')
    const jump = sp.get('button').element
    const source = { key: jump.dataset.pointerSource, address: null }
    const arrow = { source, sourceSize: 4, target: byteLoc(0x80000000) }
    jump.focus()
    expect(hover.pointerArrow.value).toEqual(arrow)
    jump.blur()
    expect(hover.pointerArrow.value).toBeNull()
    // Layout changes can move another row under a stationary pointer.
    await sp.trigger('pointerenter')
    expect(hover.pointerArrow.value).toBeNull()
    await sp.trigger('pointermove')
    expect(hover.pointerArrow.value).toEqual(arrow)
    await sp.trigger('pointerleave')
    expect(hover.pointerArrow.value).toBeNull()
  })

  it('keeps the active register as the source when addresses match or change', async () => {
    const { row, hover, values } = mountPanel()
    values.$s0 = values.$sp
    await nextTick()
    const sp = row('$sp')
    const saved = row('$s0')
    const firstKey = sp.get('button').attributes('data-pointer-source')
    const secondKey = saved.get('button').attributes('data-pointer-source')
    expect(firstKey).toBeTruthy()
    expect(secondKey).toBeTruthy()
    expect(secondKey).not.toBe(firstKey)
    await sp.trigger('pointermove')
    expect(hover.pointerArrow.value?.source.key).toBe(firstKey)
    saved.get('button').element.focus()
    await sp.trigger('pointerleave')
    expect(hover.pointerArrow.value?.source.key).toBe(secondKey)
    expect(hover.pointerArrow.value?.target).toEqual(byteLoc(0x80000000))

    values.$s0 = 0x80000004
    await nextTick()
    expect(hover.pointerArrow.value?.source.key).toBe(secondKey)
    expect(hover.pointerArrow.value?.target).toEqual(byteLoc(0x80000004))
    values.$s0 = 0
    await nextTick()
    expect(hover.pointerArrow.value).toBeNull()
  })

  it('dims only idle zeroes as register accesses change', async () => {
    const { row, lastStep } = mountPanel()
    const read = { kind: 'register', name: '$t0' } as const
    const cleared = { kind: 'register', name: '$t1' } as const
    lastStep.value = { reads: [read], writes: [cleared], changes: [] }
    await nextTick()
    expect(row('$t0').attributes('data-access')).toBe('read')
    expect(row('$t1').attributes('data-access')).toBe('write')
    expect(row('$t0').classes()).not.toContain('opacity-45')
    expect(row('$t1').classes()).not.toContain('opacity-45')
    expect(row('$t2').classes()).toContain('opacity-45')
    expect(row('$s0').classes()).not.toContain('opacity-45')

    lastStep.value = { reads: [cleared], writes: [], changes: [cleared] }
    await nextTick()
    expect(row('$t1').attributes('aria-description')).toBe('Read and changed')
    expect(row('$t1').classes()).not.toContain('opacity-45')

    lastStep.value = emptyEffects()
    await nextTick()
    expect(row('$t0').classes()).toContain('opacity-45')
    expect(row('$t1').classes()).toContain('opacity-45')
  })
})
