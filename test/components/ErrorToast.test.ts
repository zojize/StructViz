import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import ErrorToast from '~/components/ErrorToast.vue'

describe('error toast', () => {
  it('announces the error and its optional source line only while present', async () => {
    const toast = mount(ErrorToast, { props: { error: null } })
    expect(toast.find('[role="alert"]').exists()).toBe(false)
    await toast.setProps({ error: { message: 'Invalid address', line: 8 } })
    const alert = toast.get('[role="alert"]')
    expect(alert.text()).toContain('Invalid address')
    expect(alert.text()).toContain('line 8')
    await toast.setProps({ error: { message: 'Execution stopped' } })
    expect(alert.text()).toBe('Execution stopped')
    await toast.setProps({ error: null })
    expect(toast.find('[role="alert"]').exists()).toBe(false)
  })

  it('emits close from the labelled dismiss button without submitting a form', async () => {
    const toast = mount(ErrorToast, { props: { error: { message: 'Invalid address' } } })
    const dismiss = toast.get('button[aria-label="Dismiss error"]')
    expect(dismiss.attributes('type')).toBe('button')
    await dismiss.trigger('click')
    expect(toast.emitted('close')).toEqual([[]])
  })
})
