import { describe, expect, it } from 'vitest'
import { parseFieldAnnotations, parseLayoutAnnotation, parseStructAnnotations } from '../../src/composables/vizAnnotations'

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

describe('parseLayoutAnnotation', () => {
  it('parses a bare grid layout (no cols)', () => {
    expect(parseLayoutAnnotation('/** @viz-layout grid */')).toEqual({ kind: 'grid' })
  })
  it('parses grid with an explicit column count', () => {
    expect(parseLayoutAnnotation('/** @viz-layout grid 3 */')).toEqual({ kind: 'grid', cols: 3 })
  })
  it('accepts a line comment form', () => {
    expect(parseLayoutAnnotation('// @viz-layout grid 4')).toEqual({ kind: 'grid', cols: 4 })
  })
  it('returns null for a plain comment', () => {
    expect(parseLayoutAnnotation('/** just words */')).toBeNull()
  })
  it('treats grid 0 as no cols (cols must be >= 1)', () => {
    expect(parseLayoutAnnotation('/** @viz-layout grid 0 */')).toEqual({ kind: 'grid' })
  })
})
