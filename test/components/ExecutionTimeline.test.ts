import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import { nextTick, shallowReactive } from 'vue'
import ExecutionTimeline from '~/components/ExecutionTimeline.vue'

enableAutoUnmount(afterEach)

function timeline() {
  const history = shallowReactive({ firstStep: 104, position: 4200, lastStep: 4200 })
  const wrapper = mount(ExecutionTimeline, { props: { history, ready: true } })
  const slider = wrapper.get('input')
  return { history, wrapper, slider }
}

describe('execution timeline', () => {
  it('previews a drag in the retained range and requests just the destination', async () => {
    const { wrapper, slider } = timeline()
    expect(slider.attributes('min')).toBe('104')
    expect(slider.attributes('max')).toBe('4200')
    expect(slider.element.value).toBe('4200')
    await slider.trigger('pointerdown')
    expect(wrapper.emitted('pause')).toHaveLength(1)
    for (const step of [2800, 2500, 2200]) {
      slider.element.value = String(step)
      await slider.trigger('input')
    }
    expect(slider.attributes('aria-valuetext')).toBe('Step 2200 of 4200')
    expect(wrapper.text()).toContain('2200')
    expect(wrapper.emitted('seek')).toBeUndefined()
    await slider.trigger('change')
    expect(wrapper.emitted('seek')).toEqual([[2200]])
    await wrapper.setProps({ pendingStep: 2200 })
    expect(slider.element.value).toBe('2200')
    expect(slider.element.disabled).toBe(false)
  })

  it('restores the committed position on cancellation, reset and program replacement', async () => {
    const { history, wrapper, slider } = timeline()
    async function preview() {
      await slider.trigger('pointerdown')
      slider.element.value = '420'
      await slider.trigger('input')
      expect(slider.element.value).toBe('420')
    }
    await preview()
    await slider.trigger('pointercancel')
    expect(slider.element.value).toBe('4200')
    await preview()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()
    slider.element.value = '600'
    await slider.trigger('input')
    await slider.trigger('change')
    expect(slider.element.value).toBe('4200')
    await preview()
    await wrapper.setProps({ history: { ...history } })
    expect(slider.element.value).toBe('4200')
    await preview()
    await wrapper.setProps({ history: { firstStep: 0, position: 0, lastStep: 0 } })
    expect(slider.element.disabled).toBe(true)
    expect(slider.element.value).toBe('0')
    expect(wrapper.emitted('seek')).toBeUndefined()
  })

  it('commits native touch gestures once and ignores interrupted touches', async () => {
    const { wrapper, slider } = timeline()
    async function touch() {
      await slider.trigger('pointerdown', { pointerType: 'touch' })
      slider.element.value = '128'
      await slider.trigger('input')
      await slider.trigger('pointercancel', { pointerType: 'touch' })
    }
    await touch()
    await slider.trigger('touchcancel')
    expect(slider.element.value).toBe('4200')
    expect(wrapper.emitted('seek')).toBeUndefined()
    await touch()
    await slider.trigger('touchend')
    expect(wrapper.emitted('seek')).toEqual([[128]])
    await slider.trigger('change')
    expect(wrapper.emitted('seek')).toHaveLength(1)
  })

  it('tracks execution as bounds change and only enables navigation when ready', async () => {
    const { history, wrapper, slider } = timeline()
    await wrapper.setProps({ ready: false })
    expect(slider.element.disabled).toBe(true)
    history.firstStep++
    history.position++
    history.lastStep++
    await wrapper.setProps({ ready: true })
    expect(slider.attributes('min')).toBe('105')
    expect(slider.attributes('max')).toBe('4201')
    expect(slider.element.value).toBe('4201')
    expect(slider.element.disabled).toBe(false)
    expect(wrapper.emitted('seek')).toBeUndefined()
  })
})
