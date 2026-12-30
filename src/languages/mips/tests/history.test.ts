import { expect, it, vi } from 'vitest'
import { emptyEffects } from '~/language-support/effects'
import { createInstructionHistory, DATA_SEG_START, STACK_TOP } from '../history'

it('applies only words inside the active data and stack windows in either direction', () => {
  const initial = {
    registers: new Int32Array(32),
    pc: null,
    anchorLine: 0,
    outputLength: 0,
    error: null,
    events: [],
    effects: emptyEffects(),
    done: false,
    hitBreakpoint: false,
  }
  const history = createInstructionHistory(initial, new Int32Array([1]), new Int32Array([2]))
  const change = history.diffMemory(new Int32Array([3]), new Int32Array([4]), () => {})
  // Typed arrays silently discard invalid writes. Observe the attempted access instead.
  const outside = vi.fn(() => 0)
  for (const address of [DATA_SEG_START - 4, DATA_SEG_START + 4, STACK_TOP - 8, STACK_TOP, 0xFFFFFFFC]) {
    change.words.push({
      address,
      get before() { return outside() },
      get after() { return outside() },
    })
  }
  history.append(initial, change)
  expect([history.data[0], history.stack[0]]).toEqual([3, 4])
  history.seek(0)
  expect([history.data[0], history.stack[0]]).toEqual([1, 2])
  history.seek(1)
  expect([history.data[0], history.stack[0]]).toEqual([3, 4])
  expect(outside).not.toHaveBeenCalled()
})
