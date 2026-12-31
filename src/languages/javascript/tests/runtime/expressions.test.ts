import type { Parser } from 'web-tree-sitter'
import { beforeAll, describe, expect, it } from 'vitest'
import { isJsUndefined, JsUnsupportedError, UNDEFINED } from '~/languages/javascript/runtime/types'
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

describe('implicit array and object conversions', () => {
  it('converts both operands before choosing addition or concatenation', () => {
    expect(evalExpr('[2] + 3')).toBe('23')
    expect(evalExpr('1 + [2, 3]')).toBe('12,3')
    expect(evalExpr('[] + []')).toBe('')
    expect(evalExpr('({}) + null')).toBe('[object Object]null')
    expect(evalExpr('[undefined] + true')).toBe('true')
  })

  it('compares two converted strings lexicographically and mixed operands numerically', () => {
    expect(evalExpr('[10] < [2]')).toBe(true)
    expect(evalExpr('[10] < 2')).toBe(false)
    expect(evalExpr('[10] >= 2')).toBe(true)
    expect(evalExpr('[] <= false')).toBe(true)
    expect(evalExpr('[2] === "2"')).toBe(false)
  })

  it('uses joined array elements in numeric expressions', () => {
    expect(evalExpr('+[]')).toBe(0)
    expect(evalExpr('-[null]')).toBe(-0)
    expect(evalExpr('[[4]] * 2')).toBe(8)
    expect(evalExpr('[1, 2] - 1')).toBeNaN()
    expect(evalExpr('({}) / 2')).toBeNaN()
  })

  it('resizes arrays using the converted length and keeps the assigned reference', () => {
    const result = run(parser, 'const xs = [0, 1, 2]; const size = [2]; const y = xs.length = size; console.log(xs, y === size);')
    expect(result.error).toBeNull()
    expect(result.stdout).toBe('[0, 1] true\n')
    expect(run(parser, 'const xs = []; xs.length = [1, 2];').error?.message).toBe('Invalid array length')
    expect(run(parser, 'const xs = [7]; xs.length = ["-0"]; console.log(1 / xs.length, xs[0]);').stdout).toBe('Infinity undefined\n')
  })

  it('skips conversion for identity and truthiness, including arrays too large to stringify', () => {
    const result = run(parser, 'const xs = []; xs.length = 1000001; console.log(xs === xs, xs !== [], !xs, xs && 2);')
    expect(result.error).toBeNull()
    expect(result.stdout).toBe('true true false 2\n')
    expect(run(parser, 'const xs = []; xs.length = 1000001; +xs;').error?.message).toBe('Array too long to convert to a string')
  })

  it('uses the default tag when an array shadows join and rejects a hidden conversion method', () => {
    const result = run(parser, 'const xs = [3]; xs.join = false; console.log(xs + 1);')
    expect(result.error).toBeNull()
    expect(result.stdout).toBe('[object Array]1\n')
    const { error } = run(parser, 'const x = { toString: 3 };\nx + 1;')
    expect(error).toMatchObject({ kind: 'type', line: 2, message: 'Cannot convert object to primitive value' })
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

  it('reads number separators in values and numeric property names', () => {
    expect(evalExpr('1_024 + 0b1_010 + 0o1_1 + 0xF_F')).toBe(1298)
    expect(evalExpr('5_0.3_5e+1_0')).toBe(50.35e10)
    expect(evalExpr('0.0_1 + 0e1_0 + 0x0_1')).toBe(1.01)
    expect(evalExpr('({ 0x10: 1, 16: 2, 1_000: 3, 4e2: 4 })')).toEqual({ 16: 2, 1000: 3, 400: 4 })
  })

  it('uses the same key for bare, escaped and quoted property names', () => {
    expect(evalExpr('({ \\u0069f: 2 }).if')).toBe(2)
    const result = run(parser, 'const o = { \\u0061: 2, b\\u{31}: 7 }; o.\\u{61} += 3; o.a++; console.log(o["a"], o.\\u0061, o.b1);')
    expect(result.error).toBeNull()
    expect(result.stdout).toBe('6 6 7\n')
  })

  it('resolves escaped shorthand, parameter and method names by their decoded spelling', () => {
    const result = run(parser, 'function f(\\u{10400}) { return { \\u{10400} }; } const a = []; a.\\u0070ush(f(8)); console.log(a.pop().𐐀);')
    expect(result.error).toBeNull()
    expect(result.stdout).toBe('8\n')
  })

  it('decodes escaped declarations and class members without changing string keys', () => {
    const result = run(parser, 'class \\u0041 { constr\\u0075ctor(\\u0078) { this.\\u0061 = x; } } const a = new A(3); console.log(a.a, a["\\\\u0061"]);')
    expect(result.error).toBeNull()
    expect(result.stdout).toBe('3 undefined\n')
  })

  it('decodes escapes in strings and property names without interpreting escaped backslashes twice', () => {
    expect(evalExpr('"\\x41\\u0042\\u{1F331}"')).toBe('AB🌱')
    expect(evalExpr('"\\uD83C\\uDF31\\v\\0"')).toBe('🌱\v\0')
    expect(evalExpr('"\\\\u0041"')).toBe('\\u0041')
    expect(evalExpr('({ "\\u0061": 42 }).a')).toBe(42)
    for (const newline of ['\n', '\r\n', '\r', '\u2028', '\u2029'])
      expect(evalExpr(`"before\\${newline}after"`)).toBe('beforeafter')
  })

  it.each(['1_024n', '0b11n', '075', '"\\077"', '"\\09"'])('diagnoses unsupported literal %s at its source line', (literal) => {
    const result = run(parser, `let first = 1;\nconsole.log(${literal});`)
    expect(result.error).toBeInstanceOf(JsUnsupportedError)
    expect(result.error?.line).toBe(2)
    expect(result.stdout).toBe('')
  })

  it('reports an out-of-range Unicode escape at the literal instead of printing it', () => {
    const result = run(parser, 'let first = 1;\nconsole.log("\\u{110000}");')
    expect(result.error?.kind).toBe('parse')
    expect(result.error?.line).toBe(2)
    expect(result.stdout).toBe('')
  })

  it('reads an empty string literal', () => {
    expect(evalExpr('""')).toBe('')
  })
})

describe('object and array literals (incl. nested)', () => {
  it.each(['1', 'missing()'])('rejects a computed property name before evaluating %s', (value) => {
    const { context, error } = run(parser, `const k = "a";\nconst obj = { [k]: ${value} };`)
    expect(error?.message).toContain('computed property name')
    expect(error).toBeInstanceOf(JsUnsupportedError)
    expect(error?.line).toBe(2)
    expect(error?.node?.text).toBe('[k]')
    expect([...context.heap.objects.values()].some(obj => obj.props.has('[k]'))).toBe(false)
  })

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

describe('object-literal @arrow-* field hints (fieldHints)', () => {
  /** Run `code` and return the heap object bound to `varName`. */
  function heapObjOf(code: string, varName: string) {
    const res = run(parser, code)
    expect(res.error).toBeNull()
    const ref = getVar(res.context, varName) as { ref: number }
    return res.context.heap.get(ref.ref)!
  }

  it('stamps a fieldHints entry on the annotated property (direction defaults to right)', () => {
    // The comment precedes `next` — every object born at this literal carries
    // the hint on `next` and nothing on `v` (per-property, like a cpp field).
    const obj = heapObjOf(
      `function node(v, next) {
        return { v: v, /** @arrow-style horizontal @arrow-color #4ade80 */ next: next };
      }
      let a = node(1, null);`,
      'a',
    )
    expect(obj.fieldHints?.get('next')).toEqual({ direction: 'right', style: 'horizontal', color: '#4ade80' })
    // No entry for the un-annotated property.
    expect(obj.fieldHints?.has('v')).toBe(false)
  })

  it('does not allocate a fieldHints map when the literal has no annotations', () => {
    const obj = heapObjOf('let a = { v: 1, next: null };', 'a')
    expect(obj.fieldHints).toBeUndefined()
  })

  it('binds a comment BETWEEN properties to the property AFTER it, not before', () => {
    const obj = heapObjOf('let a = { v: 1, /** @arrow-color #ff0000 */ next: null };', 'a')
    expect(obj.fieldHints?.get('next')).toEqual({ direction: 'right', color: '#ff0000' })
    expect(obj.fieldHints?.has('v')).toBe(false)
  })

  it('gives each hinted property in one literal its own entry', () => {
    const obj = heapObjOf(
      `let a = {
        /** @arrow-position left */ prev: null,
        /** @arrow-position right @arrow-color #4ade80 */ next: null,
      };`,
      'a',
    )
    expect(obj.fieldHints?.get('prev')).toEqual({ direction: 'left' })
    expect(obj.fieldHints?.get('next')).toEqual({ direction: 'right', color: '#4ade80' })
  })

  it('a trailing comment (followed by no property) binds to nothing', () => {
    const obj = heapObjOf('let a = { v: 1 /** @arrow-color #ff0000 */ };', 'a')
    expect(obj.fieldHints).toBeUndefined()
  })

  it('clears a consumed hint — the property AFTER a hinted one gets no entry', () => {
    // Kills the drop-the-clear mutant: without `lastComment = undefined` after
    // each property, `y` would wrongly inherit `x`'s hint.
    const obj = heapObjOf('let a = { /** @arrow-color #ff0000 */ x: null, y: null };', 'a')
    expect(obj.fieldHints?.get('x')).toEqual({ direction: 'right', color: '#ff0000' })
    expect(obj.fieldHints?.has('y')).toBe(false)
  })

  it('binds a hint to a shorthand property ({ x } desugars to { x: x })', () => {
    const obj = heapObjOf('let n = null; let a = { /** @arrow-color #4ade80 */ n };', 'a')
    expect(obj.fieldHints?.get('n')).toEqual({ direction: 'right', color: '#4ade80' })
  })

  it('a plain (non-annotation) comment neither throws nor allocates fieldHints', () => {
    // Block-comment flavor (JSDoc-style with no @arrow-* tags)…
    const objA = heapObjOf('let a = { /** just words */ v: 1, next: null };', 'a')
    expect(objA.fieldHints).toBeUndefined()
    // …and line-comment flavor. heapObjOf asserts error === null, so both also
    // pin "comments inside object literals never throw Unsupported".
    const objB = heapObjOf(
      `let b = {
        // plain note
        v: 1,
      };`,
      'b',
    )
    expect(objB.fieldHints).toBeUndefined()
  })

  it('two annotation comments before one property: the LAST wins, no merge', () => {
    // If comments merged, direction would be 'left' and/or color #ff0000 —
    // asserting the exact object pins overwrite-not-merge semantics.
    const obj = heapObjOf(
      `let a = {
        /** @arrow-color #ff0000 @arrow-position left */
        /** @arrow-color #00ff00 */
        next: null,
      };`,
      'a',
    )
    expect(obj.fieldHints?.get('next')).toEqual({ direction: 'right', color: '#00ff00' })
  })
})

describe('object shorthand properties ({ x } → { x: x })', () => {
  it('desugars a shorthand property to the binding value', () => {
    const res = run(parser, 'let x = 1; let y = 2; let o = { x, y };')
    expect(res.error).toBeNull()
    expect(toPlain(res.context, getVar(res.context, 'o'))).toEqual({ x: 1, y: 2 })
  })

  it('mixes shorthand and longhand in one literal', () => {
    const res = run(parser, 'let a = 10; let o = { a, b: 20, c: a + 5 };')
    expect(toPlain(res.context, getVar(res.context, 'o'))).toEqual({ a: 10, b: 20, c: 15 })
  })

  it('carries a heap ref through shorthand (same object identity)', () => {
    const res = run(parser, 'let inner = { v: 1 }; let o = { inner };')
    expect(res.error).toBeNull()
    // o.inner IS inner (same ref materializes to the same nested object)
    expect(getVar(res.context, 'o')).toEqual({ ref: expect.any(Number) })
    expect(toPlain(res.context, getVar(res.context, 'o'))).toEqual({ inner: { v: 1 } })
  })

  it('a shorthand read hits the TDZ when the binding is still uninitialized', () => {
    const res = run(parser, 'let o = { a };\nlet a = 1;')
    expect(res.error).not.toBeNull()
    expect(res.error!.message).toContain('before initialization')
    expect(res.error!.message).toContain('a')
    expect(res.error!.line).toBe(1)
  })

  it('a shorthand for an undeclared name is a reference error', () => {
    const res = run(parser, 'let o = { missing };')
    expect(res.error!.message).toContain('missing is not defined')
  })
})

describe('cyclic stringification stays bounded (no stack overflow)', () => {
  it('stringifies a self-referential array as "" (matching real JS Array.join)', () => {
    const res = run(parser, 'let a = []; a.push(a); let s = a + "";')
    expect(res.error).toBeNull()
    expect(getVar(res.context, 's')).toBe('')
  })

  it('stringifies a mutually-referential pair of arrays without overflowing', () => {
    // a = [1, b], b = [2, a]. a+"" → "1," + ("2," + "") → "1,2,"
    const res = run(parser, 'let a = [1]; let b = [2, a]; a.push(b); let s = a + "";')
    expect(res.error).toBeNull()
    expect(getVar(res.context, 's')).toBe('1,2,')
  })

  it('still stringifies a shared-but-acyclic array normally (path guard, not visited-forever)', () => {
    const res = run(parser, 'let shared = [7]; let a = [shared, shared]; let s = a + "";')
    expect(res.error).toBeNull()
    // both slots stringify — the guard only trips on a true ancestor cycle
    expect(getVar(res.context, 's')).toBe('7,7')
  })
})

describe('member and index reads', () => {
  it('reads string indices and length by property key', () => {
    expect(evalExpr('"abc"[1]')).toBe('b')
    expect(evalExpr('"abc"["0"]')).toBe('a')
    expect(evalExpr('"abc"["length"]')).toBe(3)
  })

  it.each(['1.5', '"01"', '-1', '3', '""', 'true', 'null', '"missing"'])('returns the undefined sentinel for "abc"[%s]', (key) => {
    const { context, error } = run(parser, `const result = "abc"[${key}];`)
    expect(error).toBeNull()
    const value = getVar(context, 'result')
    expect(value).toBe(UNDEFINED)
    expect(isJsUndefined(value!)).toBe(true)
  })

  it.each(['obj?.x', 'obj?.[0]', 'fn?.()', 'obj?.push(1)', 'obj?.[k]()'])('identifies optional chaining in %s', (expr) => {
    const { error } = run(parser, `${expr};`)
    expect(error?.message).toContain('optional chaining')
    expect(error).toBeInstanceOf(JsUnsupportedError)
    expect(error?.node?.text).toBe('?.')
  })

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
  it.each([
    ['null[key()]', 'read', 'null', 'key\n'],
    ['undefined[key()]++', 'read', 'undefined', 'key\n'],
    ['null[key()] += value()', 'read', 'null', 'key\n'],
    ['undefined[key()](value())', 'read', 'undefined', 'key\n'],
    ['null[key()] = value()', 'set', 'null', 'key\nvalue\n'],
  ])('evaluates the key without converting it in %s', (expression, action, receiver, output) => {
    const result = run(parser, `
      function key() { console.log("key"); return { toString: 0 }; }
      function value() { console.log("value"); return 7; }
      ${expression};
    `)
    expect(result.stdout).toBe(output)
    expect(result.error).toMatchObject({ kind: 'type', line: 4, message: `Cannot ${action} properties of ${receiver}` })
    expect(result.context.stepReads).toEqual([])
  })

  it('converts computed keys for live receivers and built-in methods', () => {
    const result = run(parser, 'const a = []; a[["push"]](7); console[["log"]](a[[0]]);')
    expect(result.error).toBeNull()
    expect(result.stdout).toBe('7\n')
    expect(run(parser, 'const a = {}; a[{ toString: 0 }] = 3;').error?.message).toBe('Cannot convert object to primitive value')
  })

  it('describes a plain key without joining an array or reporting field reads on a null receiver', () => {
    expect(run(parser, 'null[{}];').error?.message).toBe('Cannot read properties of null (reading \'#<Object>\')')
    const result = run(parser, 'const a = [7]; null[a];')
    expect(result.error?.message).toBe('Cannot read properties of null')
    expect(result.context.stepReads.map(read => read.loc.key)).toEqual(['f0:a'])
  })

  it.each(['null', 'undefined'])('evaluates the key and value before a failed store on %s', (receiver) => {
    const result = run(parser, `
      let a = ${receiver};
      function key() { console.log("key"); return "x"; }
      function value() { console.log("value"); a = {}; return 7; }
      a[key()] = value();
    `)
    expect(result.stdout).toBe('key\nvalue\n')
    expect(result.error).toMatchObject({ kind: 'type', line: 5, message: `Cannot set properties of ${receiver} (setting 'x')` })
    expect(toPlain(result.context, getVar(result.context, 'a'))).toEqual({})
  })

  it('keeps earlier writes in order when a simple assignment fails', () => {
    const result = run(parser, 'let a = null; let i = 0; let j = 0; a[i++] = ++j;')
    expect(result.error?.kind).toBe('type')
    const writes = result.context.events.filter(event => event.kind === 'write')
    expect(writes.map(event => event.target.loc.key)).toEqual(['f0:i', 'f0:j'])
  })

  it.each(['a[i++] += i++', 'a[i++]++'])('reads the current value before updating %s', (expression) => {
    const result = run(parser, `let a = null; let i = 0; ${expression};`)
    expect(result.error?.message).toContain('Cannot read properties of null')
    expect(getVar(result.context, 'i')).toBe(1)
  })

  it.each([
    ['a.x = missing()', 0],
    ['a[i++] = missing()', 1],
    ['a[missing()] = i++', 0],
    ['missing[i++] = i++', 0],
    ['missing = i++', 1],
    ['missing += i++', 0],
  ] as const)('reports the first failure in %s', (expression, count) => {
    const result = run(parser, `let a = null; let i = 0; ${expression};`)
    expect(result.error).toMatchObject({ kind: 'reference', message: 'missing is not defined' })
    expect(getVar(result.context, 'i')).toBe(count)
  })

  it.each(['=', '+='])('evaluates the RHS before a primitive property store with %s', (operator) => {
    const result = run(parser, `let i = 0; const n = 3; n.x ${operator} i++;`)
    expect(result.error?.kind).toBe('type')
    expect(getVar(result.context, 'i')).toBe(1)
  })

  it('captures the receiver and computed key once, then uses the current key value at each access', () => {
    const result = run(parser, `
      let a = [3, 7];
      const original = a;
      const index = [0];
      function key() { console.log("key"); return index; }
      function value() { a = [9]; index[0] = 1; return 2; }
      a[key()] += value();
      console.log(original[0], original[1], a[0]);
    `)
    expect(result.error).toBeNull()
    expect(result.stdout).toBe('key\n3 5 9\n')
  })

  it('keeps a temporary key alive during a nested call', () => {
    const result = run(parser, 'const a = {}; function value() { return 8; } a[["x"]] = value(); console.log(a.x);')
    expect(result.error).toBeNull()
    expect(result.stdout).toBe('8\n')
  })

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
