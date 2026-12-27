import type { Parser } from 'web-tree-sitter'
import { beforeAll, describe, expect, it } from 'vitest'
import { JsUnsupportedError } from '~/languages/javascript/runtime/types'
import { getJsParser, getVar, run, toPlain } from './harness'

let parser: Parser
beforeAll(async () => {
  parser = await getJsParser()
})

describe('let / const declaration', () => {
  it('declares and reads let and const', () => {
    const res = run(parser, 'let a = 1; const b = 2; let c = a + b;')
    expect(res.error).toBeNull()
    expect(getVar(res.context, 'a')).toBe(1)
    expect(getVar(res.context, 'b')).toBe(2)
    expect(getVar(res.context, 'c')).toBe(3)
  })

  it('declares an uninitialized let as undefined', () => {
    const res = run(parser, 'let u;')
    expect(toPlain(res.context, getVar(res.context, 'u'))).toBe('undefined')
  })

  it.each([
    ['let [a, b] = [1, 2];', '[a, b]'],
    ['const { x } = obj;', '{ x }'],
    ['if (true) let [a] = [1];', '[a]'],
    ['for (let [n] = [1]; n < 3; n++) {}', '[n]'],
    ['for (const { x } = obj; false;) {}', '{ x }'],
  ])('rejects destructuring before binding or evaluating the initializer in %s', (code, pattern) => {
    const { context, error } = run(parser, code)
    expect(error?.message).toContain('destructuring pattern')
    expect(error).toBeInstanceOf(JsUnsupportedError)
    expect(error?.node?.text).toBe(pattern)
    expect(context.frames[0].scopes.some(scope => scope.has(pattern))).toBe(false)
    expect(context.heap.objects.size).toBe(0)
  })

  it('names var declarations in the unsupported diagnostic', () => {
    const { error } = run(parser, 'var x = 1;')
    expect(error).toBeInstanceOf(JsUnsupportedError)
    expect(error?.message).toContain('var declaration')
  })

  it.each([
    'let x = 1;\nlet x = 2;',
    'const x = 1;\nconst x = 2;',
    '{ const x = 1;\nlet x; }',
    'let x = 1,\nx = 2;',
    'for (let x = 0,\nx = 1; false;) {}',
  ])('rejects the second declaration of a name in the same scope in %s', (code) => {
    const { error } = run(parser, code)
    expect(error?.kind).toBe('runtime')
    expect(error?.message).toContain('Identifier \'x\' has already been declared')
    expect(error?.line).toBe(2)
    expect(error?.node?.text).toBe('x')
  })

  it.each(['const x;', '{ const a = 1, x; }', 'for (const x; false;) {}'])('rejects a missing const initializer in %s', (code) => {
    const { error } = run(parser, code)
    expect(error?.kind).toBe('runtime')
    expect(error?.message).toContain('Missing initializer in const declaration')
    expect(error?.node?.text).toBe('x')
  })

  it.each(['if (true) const x;', 'if (true) let x = missing();'])('rejects an unbraced declaration before its initializer in %s', (code) => {
    const { error } = run(parser, code)
    expect(error?.kind).toBe('runtime')
    expect(error?.message).toContain('braces')
    expect(error?.node?.text).toBe('x')
  })

  it('does not overwrite a same-named binding with an unbraced declaration', () => {
    const { context, error } = run(parser, 'let x = 1; if (true) let x = 2;')
    expect(error?.kind).toBe('runtime')
    expect(getVar(context, 'x')).toBe(1)
  })

  it('allows let as a property name and inside strings and comments', () => {
    const result = run(parser, 'const obj = { let: 0 }; obj.let = 1; /* let = 2 */ console.log("let =", obj.let);')
    expect(result.error).toBeNull()
    expect(result.stdout).toBe('let = 1\n')
  })
})

describe('const-assign error', () => {
  it('throws with the variable name and line number', () => {
    const res = run(parser, 'const c = 1;\nc = 2;')
    expect(res.error).not.toBeNull()
    expect(res.error!.message).toContain('constant')
    expect(res.error!.message).toContain('c')
    expect(res.error!.line).toBe(2)
  })

  it('allows mutating a const-bound object (const binds the ref, not contents)', () => {
    const res = run(parser, 'const o = { a: 1 }; o.a = 2; o.b = 3;')
    expect(res.error).toBeNull()
    expect(toPlain(res.context, getVar(res.context, 'o'))).toEqual({ a: 2, b: 3 })
  })

  it('rejects rebinding the const itself', () => {
    const res = run(parser, 'const o = { a: 1 };\no = { a: 2 };')
    expect(res.error!.message).toContain('constant')
    expect(res.error!.line).toBe(2)
  })
})

describe('temporal dead zone (TDZ)', () => {
  it('reading a let before its declaration line throws with line info', () => {
    const res = run(parser, 'let a = x;\nlet x = 5;')
    expect(res.error).not.toBeNull()
    expect(res.error!.message).toContain('before initialization')
    expect(res.error!.message).toContain('x')
    expect(res.error!.line).toBe(1)
  })

  it('an inner-block let shadows before its init even when an outer binding exists', () => {
    // `captured = x` reads the INNER hoisted x (TDZ), not the outer x=1.
    const res = run(parser, `
      let x = 1;
      let captured = 0;
      {
        captured = x;
        let x = 2;
      }
    `)
    expect(res.error).not.toBeNull()
    expect(res.error!.message).toContain('before initialization')
  })
})

describe('block scoping + shadowing', () => {
  it('resolves undefined in a loop and restores the built-in value on exit', () => {
    const result = run(parser, `
      let sum = 0;
      for (let undefined = 1; undefined < 4; undefined++) sum += undefined;
      { let undefined; undefined = 9; console.log(undefined); }
      console.log(sum, undefined);
    `)
    expect(result.error).toBeNull()
    expect(result.stdout).toBe('9\n6 undefined\n')
  })

  it('checks initialization and capture before falling back to undefined', () => {
    const early = run(parser, '{ console.log(undefined); const undefined = 3; }')
    expect(early.error?.message).toContain('before initialization')
    expect(early.stdout).toBe('')
    const captured = run(parser, '{ const undefined = 3; function read() { return undefined; } read(); }')
    expect(captured.error?.message).toContain('closure over \'undefined\'')
  })

  it('keeps an unbound undefined read-only and respects local constants', () => {
    const global = run(parser, 'undefined = 5;')
    expect(global.error?.kind).toBe('unsupported')
    expect(global.context.globals.has('undefined')).toBe(false)
    const local = run(parser, '{ const undefined = 1; undefined++; }')
    expect(local.error?.message).toContain('Assignment to constant variable')
  })

  it('an inner block shadows an outer binding without leaking', () => {
    const res = run(parser, `
      let x = 1;
      let inner = 0;
      let outer = 0;
      {
        let x = 2;
        inner = x;
      }
      outer = x;
    `)
    expect(res.error).toBeNull()
    expect(getVar(res.context, 'inner')).toBe(2)
    expect(getVar(res.context, 'outer')).toBe(1)
  })

  it('a block-local let is not visible after the block', () => {
    const res = run(parser, '{ let secret = 9; }\nlet leak = secret;')
    expect(res.error!.message).toContain('secret is not defined')
    expect(res.error!.line).toBe(2)
  })
})

describe('if / else', () => {
  it('takes the then-branch', () => {
    const res = run(parser, 'let y = 0; if (1 < 2) { y = 10; } else { y = 20; }')
    expect(getVar(res.context, 'y')).toBe(10)
  })

  it('takes the else-branch', () => {
    const res = run(parser, 'let y = 0; if (1 > 2) { y = 10; } else { y = 20; }')
    expect(getVar(res.context, 'y')).toBe(20)
  })

  it('chains else-if', () => {
    const res = run(parser, `
      let a = 5;
      let label = "";
      if (a < 0) { label = "neg"; }
      else if (a === 0) { label = "zero"; }
      else { label = "pos"; }
    `)
    expect(getVar(res.context, 'label')).toBe('pos')
  })
})

describe('while loop', () => {
  it('computes a factorial', () => {
    const res = run(parser, `
      let n = 5;
      let fact = 1;
      while (n > 1) {
        fact = fact * n;
        n = n - 1;
      }
    `)
    expect(getVar(res.context, 'fact')).toBe(120)
  })

  it('honors break', () => {
    const res = run(parser, `
      let sum = 0;
      let i = 0;
      while (true) {
        if (i >= 5) break;
        sum = sum + i;
        i = i + 1;
      }
    `)
    expect(getVar(res.context, 'sum')).toBe(10)
  })
})

describe('do-while loop', () => {
  it('runs the body at least once and loops while the condition holds', () => {
    const res = run(parser, `
      let x = 0;
      let count = 0;
      do {
        count = count + 1;
        x = x + 10;
      } while (x < 30);
    `)
    expect(getVar(res.context, 'count')).toBe(3)
    expect(getVar(res.context, 'x')).toBe(30)
  })
})

describe('for loop', () => {
  it('exits the loop scope on break and propagates a return from the body', () => {
    const { context, error, stdout } = run(parser, `
      function first() { for (let i = 4; i < 5; i++) return i; }
      let i = 7;
      for (let i = 0; i < 3; i++) break;
      console.log(i, first());
    `)
    expect(error).toBeNull()
    expect(stdout).toBe('7 4\n')
    expect(context.frames[0].scopes).toHaveLength(1)
  })

  it('sums with a for-scoped let counter', () => {
    const res = run(parser, `
      let sum = 0;
      for (let i = 1; i <= 5; i = i + 1) {
        sum = sum + i;
      }
    `)
    expect(res.error).toBeNull()
    expect(getVar(res.context, 'sum')).toBe(15)
  })

  it('scopes the loop variable to the loop (not visible afterward)', () => {
    const res = run(parser, `
      let sum = 0;
      for (let i = 0; i < 3; i = i + 1) { sum = sum + i; }
      let after = i;
    `)
    expect(getVar(res.context, 'sum')).toBe(3)
    expect(res.error!.message).toContain('i is not defined')
  })

  it('gives the body a fresh block scope each iteration', () => {
    const res = run(parser, `
      let arr = [];
      for (let i = 0; i < 3; i = i + 1) {
        let doubled = i * 2;
        arr.push(doubled);
      }
    `)
    expect(toPlain(res.context, getVar(res.context, 'arr'))).toEqual([0, 2, 4])
  })

  it('honors continue', () => {
    const res = run(parser, `
      let sum = 0;
      for (let i = 0; i < 10; i = i + 1) {
        if (i % 2 === 0) continue;
        sum = sum + i;
      }
    `)
    expect(getVar(res.context, 'sum')).toBe(25) // 1+3+5+7+9
  })
})

describe('increment / augmented assignment as statements', () => {
  it('supports x++ / ++x and += -= *=', () => {
    const res = run(parser, `
      let a = 1;
      a++;
      ++a;
      let b = 10;
      b += 5;
      b -= 3;
      b *= 2;
    `)
    expect(getVar(res.context, 'a')).toBe(3)
    expect(getVar(res.context, 'b')).toBe(24) // ((10+5)-3)*2
  })

  it('postfix returns the old value, prefix the new', () => {
    const res = run(parser, 'let a = 5; let post = a++; let b = 5; let pre = ++b;')
    expect(getVar(res.context, 'post')).toBe(5)
    expect(getVar(res.context, 'a')).toBe(6)
    expect(getVar(res.context, 'pre')).toBe(6)
    expect(getVar(res.context, 'b')).toBe(6)
  })
})

describe('comments in control flow', () => {
  it('reads the condition after a comment in nested parentheses', () => {
    const { error, stdout } = run(parser, 'let n = 0; while (/* count */ (// bound\nn < 2)) n++; console.log(n);')
    expect(error).toBeNull()
    expect(stdout).toBe('2\n')
  })

  it('executes the alternative once even when a comment follows else', () => {
    const { error, stdout } = run(parser, 'if (false) console.log(0); else /* fallback */ if (true) console.log(1);')
    expect(error).toBeNull()
    expect(stdout).toBe('1\n')
  })

  it('resolves a grouped assignment target and its index exactly once', () => {
    const { error, stdout } = run(parser, 'let xs = [5, 10]; let i = 0; (/* first */ xs[i++]) += 2; (xs[i])++; console.log(i, xs[0], xs[1]);')
    expect(error).toBeNull()
    expect(stdout).toBe('1 7 11\n')
  })
})
