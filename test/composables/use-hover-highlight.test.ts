import { describe, expect, it } from 'vitest'
import { createApp, defineComponent, h } from 'vue'
import { provideHoverHighlight, useHoverHighlight } from '../../src/composables/useHoverHighlight'
import { byteLoc } from '../../src/language-support/contract/values'

function runInApp<T>(fn: () => T): T {
  let captured!: T
  const Child = defineComponent({
    setup() {
      captured = fn()
      return () => null
    },
  })
  const Parent = defineComponent({
    setup() {
      provideHoverHighlight()
      return () => h(Child)
    },
  })
  const app = createApp(Parent)
  app.mount(document.createElement('div'))
  return captured
}

describe('useHoverHighlight', () => {
  it('starts null', () => {
    const s = runInApp(() => useHoverHighlight())
    expect(s.loc.value).toBe(null)
    expect(s.fieldLoc.value).toBe(null)
    expect(s.source.value).toBe(null)
  })

  it('setHover records loc and source together', () => {
    const s = runInApp(() => useHoverHighlight())
    s.setHover(byteLoc(42), 'stack')
    expect(s.loc.value).toEqual({ key: '2a', address: 42 })
    expect(s.source.value).toBe('stack')
  })

  it('setHover(null, null) clears both', () => {
    const s = runInApp(() => useHoverHighlight())
    s.setHover(byteLoc(42), 'stack')
    s.setHover(null, null)
    expect(s.loc.value).toBe(null)
    expect(s.source.value).toBe(null)
  })

  it('accepts addressless locs (object producers)', () => {
    const s = runInApp(() => useHoverHighlight())
    s.setHover({ key: '#7', address: null }, 'ds')
    expect(s.loc.value).toEqual({ key: '#7', address: null })
    expect(s.source.value).toBe('ds')
  })

  it('setField does not affect loc/source', () => {
    const s = runInApp(() => useHoverHighlight())
    s.setHover(byteLoc(10), 'stack')
    s.setField(byteLoc(20))
    expect(s.loc.value).toEqual(byteLoc(10))
    expect(s.source.value).toBe('stack')
    expect(s.fieldLoc.value).toEqual(byteLoc(20))
  })

  it('activeArrowSources unions arrow source keys', () => {
    const s = runInApp(() => useHoverHighlight())
    s.setPointerArrow({ source: byteLoc(0x10), sourceSize: 4, target: byteLoc(0x20) })
    s.setPinnedArrows([{ source: byteLoc(0x30), sourceSize: 4, target: byteLoc(0x40) }])
    s.setAmbientArrows([{ source: { key: '#3.next', address: null }, sourceSize: 0, target: { key: '#4', address: null } }])
    expect(s.activeArrowSources.value).toEqual(new Set(['10', '30', '#3.next']))
  })

  it('clear() resets everything', () => {
    const s = runInApp(() => useHoverHighlight())
    s.setHover(byteLoc(10), 'heap')
    s.setField(byteLoc(20))
    s.clear()
    expect(s.loc.value).toBe(null)
    expect(s.fieldLoc.value).toBe(null)
    expect(s.source.value).toBe(null)
  })

  it('throws if used without provider', () => {
    expect(() => useHoverHighlight()).toThrow(/provideHoverHighlight/)
  })
})
