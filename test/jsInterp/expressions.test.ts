import type { Parser } from 'web-tree-sitter'
import { beforeAll, describe, expect, it } from 'vitest'
import { getJsParser, getVar, run, toPlain } from './harness'

let parser: Parser
beforeAll(async () => {
  parser = await getJsParser()
})

/** Evaluate `expr` by binding it to `__r` and returning that binding, plain. */
function evalExpr(code: string): unknown {
  const res = run(parser, `let __r = ${code};`)
  expect(res.error).toBeNull()
  return toPlain(res.context, getVar(res.context, '__r'))
}

describe('arithmetic', () => {
  it('adds, subtracts, multiplies, divides, mods numbers', () => {
    expect(evalExpr('1 + 2')).toBe(3)
    expect(evalExpr('10 - 4')).toBe(6)
    expect(evalExpr('3 * 4')).toBe(12)
    expect(evalExpr('20 / 5')).toBe(4)
    expect(evalExpr('17 % 5')).toBe(2)
  })

  it('honors operator precedence (* / % before + -)', () => {
    expect(evalExpr('1 + 2 * 3')).toBe(7)
    // 1 + (2*3) - ((4/2) % 3) === 1 + 6 - 2 === 5
    expect(evalExpr('1 + 2 * 3 - 4 / 2 % 3')).toBe(5)
    expect(evalExpr('(1 + 2) * 3')).toBe(9)
  })

  it('applies unary minus and plus', () => {
    expect(evalExpr('-5')).toBe(-5)
    expect(evalExpr('-(2 + 3)')).toBe(-5)
    expect(evalExpr('3 - -2')).toBe(5)
  })
})

describe('string concatenation (real JS + coercion)', () => {
  it('concatenates two strings', () => {
    expect(evalExpr('"a" + "b"')).toBe('ab')
  })

  it('string + number coerces the number to string', () => {
    expect(evalExpr('"count: " + 5')).toBe('count: 5')
    expect(evalExpr('1 + "x"')).toBe('1x')
  })

  it('left-associates so number+number happens before the string joins', () => {
    // (1 + 2) is numeric 3, then + "!" concatenates → "3!"
    expect(evalExpr('1 + 2 + "!"')).toBe('3!')
    // "!" + 1 + 2 → "!1" then "!12" (string sticks left-to-right)
    expect(evalExpr('"!" + 1 + 2')).toBe('!12')
  })
})

describe('comparison operators', () => {
  it('orders numbers', () => {
    expect(evalExpr('1 < 2')).toBe(true)
    expect(evalExpr('2 <= 2')).toBe(true)
    expect(evalExpr('3 > 5')).toBe(false)
    expect(evalExpr('5 >= 5')).toBe(true)
  })

  it('supports strict === and !== with no coercion', () => {
    expect(evalExpr('1 === 1')).toBe(true)
    expect(evalExpr('1 === 2')).toBe(false)
    expect(evalExpr('1 !== 2')).toBe(true)
    // strictness: number 1 is NOT === string "1"
    expect(evalExpr('1 === "1"')).toBe(false)
    expect(evalExpr('true === true')).toBe(true)
    expect(evalExpr('null === null')).toBe(true)
  })
})

describe('logical operators + precedence', () => {
  it('evaluates && and ||', () => {
    expect(evalExpr('true && true')).toBe(true)
    expect(evalExpr('true && false')).toBe(false)
    expect(evalExpr('false || true')).toBe(true)
    expect(evalExpr('!false')).toBe(true)
  })

  it('&& binds tighter than || ', () => {
    // false && true || true  ===  (false && true) || true  === true
    expect(evalExpr('false && true || true')).toBe(true)
    // true || false && false  ===  true || (false && false)  === true
    expect(evalExpr('true || false && false')).toBe(true)
  })

  it('short-circuits and returns the operand value (JS semantics)', () => {
    // && returns first falsy or last; || returns first truthy or last
    expect(evalExpr('0 && 5')).toBe(0)
    expect(evalExpr('3 && 5')).toBe(5)
    expect(evalExpr('0 || 7')).toBe(7)
    expect(evalExpr('2 || 7')).toBe(2)
  })
})

describe('ternary', () => {
  it('selects the branch by the condition', () => {
    expect(evalExpr('1 < 2 ? 10 : 20')).toBe(10)
    expect(evalExpr('1 > 2 ? 10 : 20')).toBe(20)
  })
})

describe('literals', () => {
  it('parses number / string / boolean / null / undefined', () => {
    expect(evalExpr('42')).toBe(42)
    expect(evalExpr('3.5')).toBe(3.5)
    expect(evalExpr('"hi"')).toBe('hi')
    expect(evalExpr('true')).toBe(true)
    expect(evalExpr('false')).toBe(false)
    expect(evalExpr('null')).toBe(null)
    expect(evalExpr('undefined')).toBe('undefined') // toPlain marks the sentinel
  })

  it('reads an empty string literal', () => {
    expect(evalExpr('""')).toBe('')
  })
})

describe('object and array literals (incl. nested)', () => {
  it('builds a flat object', () => {
    expect(evalExpr('{ a: 1, b: "hi", c: true }')).toEqual({ a: 1, b: 'hi', c: true })
  })

  it('builds an array', () => {
    expect(evalExpr('[1, 2, 3]')).toEqual([1, 2, 3])
  })

  it('nests objects and arrays', () => {
    expect(evalExpr('{ inner: { deep: [1, { k: 2 }] } }')).toEqual({
      inner: { deep: [1, { k: 2 }] },
    })
  })

  it('preserves object property insertion order', () => {
    const res = run(parser, 'let o = { z: 1, a: 2, m: 3 };')
    const ref = getVar(res.context, 'o') as { ref: number }
    const obj = res.context.heap.get(ref.ref)!
    expect([...obj.props.keys()]).toEqual(['z', 'a', 'm'])
  })

  it('tracks array length', () => {
    const res = run(parser, 'let a = [10, 20, 30];')
    const ref = getVar(res.context, 'a') as { ref: number }
    expect(res.context.heap.get(ref.ref)!.props.get('length')).toBe(3)
  })
})

describe('member and index reads', () => {
  it('reads a property with dot notation', () => {
    expect(evalExpr('({ a: 7 }).a')).toBe(7)
  })

  it('reads array elements and .length', () => {
    const res = run(parser, 'let a = [5, 6, 7]; let first = a[0]; let n = a.length;')
    expect(getVar(res.context, 'first')).toBe(5)
    expect(getVar(res.context, 'n')).toBe(3)
  })

  it('reads a missing property as undefined (NOT an error)', () => {
    const res = run(parser, 'let o = { a: 1 }; let m = o.b;')
    expect(res.error).toBeNull()
    expect(toPlain(res.context, getVar(res.context, 'm'))).toBe('undefined')
  })
})

describe('member and index writes', () => {
  it('writes through dot and bracket notation', () => {
    const res = run(parser, 'let o = { a: 1 }; o.a = 5; o["b"] = 6;')
    expect(toPlain(res.context, getVar(res.context, 'o'))).toEqual({ a: 5, b: 6 })
  })

  it('writes array elements', () => {
    const res = run(parser, 'let a = [1, 2, 3]; a[0] = 9; a[3] = 4;')
    expect(toPlain(res.context, getVar(res.context, 'a'))).toEqual([9, 2, 3, 4])
  })
})

describe('write-through-ref aliasing', () => {
  it('two bindings referencing one object see each others writes', () => {
    const res = run(parser, `
      let a = { x: 1 };
      let b = a;
      b.x = 42;
      let viaA = a.x;
    `)
    expect(res.error).toBeNull()
    // same identity: both hold the same ref
    expect(getVar(res.context, 'a')).toEqual(getVar(res.context, 'b'))
    expect(getVar(res.context, 'viaA')).toBe(42)
  })
})
