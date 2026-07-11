import { describe, expect, it } from 'vitest'
import { parseFieldAnnotations, parseStructAnnotations } from '../../src/composables/vizAnnotations'

describe('parseFieldAnnotations', () => {
  it('parses a full annotation comment', () => {
    expect(parseFieldAnnotations('/** @arrow-position right @arrow-color #4ade80 @arrow-style horizontal */')).toEqual({
      direction: 'right',
      color: '#4ade80',
      style: 'horizontal',
    })
  })
  it('defaults direction to right when only color is present', () => {
    expect(parseFieldAnnotations('/** @arrow-color red */')).toEqual({ direction: 'right', color: 'red' })
  })
  it('parses fallback style', () => {
    expect(parseFieldAnnotations('/** @arrow-style horizontal @arrow-fallback-style bezier */'))
      .toMatchObject({ style: 'horizontal', fallbackStyle: 'bezier' })
  })
  it('returns null for a plain comment', () => {
    expect(parseFieldAnnotations('/** just words */')).toBeNull()
  })
})

describe('parseStructAnnotations', () => {
  it('parses anchor and size', () => {
    expect(parseStructAnnotations('/** @arrow-anchor closest @arrow-size 30 */')).toEqual({ arrowAnchor: 'closest', arrowSize: 30 })
  })
  it('returns null for a plain comment', () => {
    expect(parseStructAnnotations('// nothing here')).toBeNull()
  })
})
