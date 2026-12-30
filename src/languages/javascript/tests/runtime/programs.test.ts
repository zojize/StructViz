import type { Parser } from 'web-tree-sitter'
import type { JsRef } from '~/languages/javascript/runtime/types'
import { beforeAll, describe, expect, it } from 'vitest'
import { getJsParser, getVar, run, toPlain } from './harness'

let parser: Parser

it('preserves missing slots, trailing commas and inline comments in array literals', () => {
  const result = run(parser, 'const a = [, /* empty */ , 7, ,]; console.log(a.length, a[0], a[2], a[3]);')
  expect(result.error).toBeNull()
  expect(result.stdout).toBe('4 undefined 7 undefined\n')
})

it('allows absent for-loop clauses and pauses on each implicit test', () => {
  const result = run(parser, 'let i = 0; for (;;) { if (++i === 3) break; } for (; i < 5;) i++; console.log(i);')
  expect(result.error).toBeNull()
  expect(result.stdout).toBe('5\n')
})
beforeAll(async () => {
  parser = await getJsParser()
})

describe('sum over an array', () => {
  it('loops with arr.length and accumulates', () => {
    const res = run(parser, `
      let arr = [10, 20, 30, 40];
      let sum = 0;
      for (let i = 0; i < arr.length; i = i + 1) {
        sum = sum + arr[i];
      }
      console.log("sum:", sum);
    `)
    expect(res.error).toBeNull()
    expect(getVar(res.context, 'sum')).toBe(100)
    expect(res.stdout).toBe('sum: 100\n')
  })
})

describe('linked-list build + traverse', () => {
  it('builds nodes with a next ref and walks them to null', () => {
    const res = run(parser, `
      let head = null;
      for (let i = 3; i >= 1; i = i - 1) {
        head = { value: i, next: head };
      }
      let values = [];
      let node = head;
      while (node !== null) {
        values.push(node.value);
        node = node.next;
      }
    `)
    expect(res.error).toBeNull()
    // The heap graph materializes as a nested chain ending in null.
    expect(toPlain(res.context, getVar(res.context, 'head'))).toEqual({
      value: 1,
      next: { value: 2, next: { value: 3, next: null } },
    })
    expect(toPlain(res.context, getVar(res.context, 'values'))).toEqual([1, 2, 3])
  })

  it('uses an array as a stack via push/pop', () => {
    const res = run(parser, `
      let stack = [];
      stack.push(1);
      stack.push(2);
      stack.push(3);
      let top = stack.pop();
      let size = stack.length;
    `)
    expect(getVar(res.context, 'top')).toBe(3)
    expect(getVar(res.context, 'size')).toBe(2)
    expect(toPlain(res.context, getVar(res.context, 'stack'))).toEqual([1, 2])
  })
})

describe('nested objects', () => {
  it('materializes a deep config graph', () => {
    const res = run(parser, `
      let config = {
        name: "app",
        settings: { debug: true, level: 3 },
        tags: ["a", "b"]
      };
    `)
    expect(toPlain(res.context, getVar(res.context, 'config'))).toEqual({
      name: 'app',
      settings: { debug: true, level: 3 },
      tags: ['a', 'b'],
    })
  })
})

describe('console.log stringification (documented format)', () => {
  it('prints primitives space-joined, strings unquoted at top level', () => {
    const res = run(parser, 'console.log("hello", 42, true, null);')
    expect(res.stdout).toBe('hello 42 true null\n')
  })

  it('prints the undefined sentinel as undefined', () => {
    const res = run(parser, 'let u; console.log(u);')
    expect(res.stdout).toBe('undefined\n')
  })

  it('expands a shallow object as {a: 1, b: \'hi\', c: true}', () => {
    const res = run(parser, 'console.log({ a: 1, b: "hi", c: true });')
    expect(res.stdout).toBe('{a: 1, b: \'hi\', c: true}\n')
  })

  it('prints arrays as [1, 2, 3]', () => {
    const res = run(parser, 'console.log([1, 2, 3]);')
    expect(res.stdout).toBe('[1, 2, 3]\n')
  })

  it('shows nested object refs as #id (shallow, identity — not recursive)', () => {
    const res = run(parser, `
      let inner = { x: 1 };
      let outer = { inner: inner };
      console.log(outer);
    `)
    const innerRef = getVar(res.context, 'inner') as JsRef
    expect(res.stdout).toBe(`{inner: #${innerRef.ref}}\n`)
  })

  it('shows array-of-object elements as #id', () => {
    const res = run(parser, `
      let a = { v: 1 };
      let b = { v: 2 };
      console.log([a, b]);
    `)
    const aRef = getVar(res.context, 'a') as JsRef
    const bRef = getVar(res.context, 'b') as JsRef
    expect(res.stdout).toBe(`[#${aRef.ref}, #${bRef.ref}]\n`)
  })

  it('accumulates output across a loop', () => {
    const res = run(parser, 'for (let i = 1; i <= 3; i = i + 1) { console.log("i =", i); }')
    expect(res.stdout).toBe('i = 1\ni = 2\ni = 3\n')
  })
})

describe('runtime errors carry the source line', () => {
  it('reads a property of null → error with line', () => {
    const res = run(parser, 'let x = null;\nlet y = x.foo;')
    expect(res.error!.message).toContain('Cannot read properties of null')
    expect(res.error!.message).toContain('foo')
    expect(res.error!.line).toBe(2)
  })

  it('undefined property read is NOT an error — it yields undefined', () => {
    const res = run(parser, 'let o = {}; let m = o.missing; console.log(m);')
    expect(res.error).toBeNull()
    expect(res.stdout).toBe('undefined\n')
  })

  it('index write past length grows the array', () => {
    const res = run(parser, 'let a = [1]; a[2] = 9;')
    expect(toPlain(res.context, getVar(res.context, 'a'))).toEqual([1, '<none>', 9])
  })
})

describe('call evaluation', () => {
  it.each([
    ['const a = {};', 'a.push'],
    ['const a = [];', 'a.missing'],
    ['const a = []; a.push = 0;', '(/* callee */ (a.push))'],
    ['const a = { push: 0 };', '(a["push"])'],
    ['const console = {};', '(console.log)'],
    ['const a = 0;', '(a)'],
    ['function get() { return null; }', '(get())'],
    ['', '(null)'],
    ['', '(undefined)'],
  ])('evaluates arguments before rejecting %s %s', (setup, callee) => {
    const result = run(parser, `let i = 0; ${setup} ${callee}(i++, i++);`)
    expect(result.error?.kind).toBe('type')
    expect(result.error?.message).toContain('is not a function')
    expect(getVar(result.context, 'i')).toBe(2)
  })

  it('keeps the first argument error and the output before it on a missing method', () => {
    const result = run(parser, 'const a = {}; a.push(console.log(1), missing, console.log(2));')
    expect(result.stdout).toBe('1\n')
    expect(result.error?.message).toBe('missing is not defined')
  })

  it('keeps the receiver of a grouped call while nested arguments replace the binding', () => {
    const result = run(parser, `
      let a = [1];
      const original = a;
      function replace() { a = []; return 2; }
      ((a.push))((replace)());
      ((console).log)((original.pop)(), original.length, a.length);
    `)
    expect(result.error).toBeNull()
    expect(result.stdout).toBe('2 1 0\n')
  })

  it('evaluates a computed method once and before the arguments', () => {
    const result = run(parser, `
      const a = [];
      function key() { console.log(1); return "push"; }
      function arg() { console.log(2); return 3; }
      (a[key()])(arg());
      console.log(a[0]);
    `)
    expect(result.error).toBeNull()
    expect(result.stdout).toBe('1\n2\n3\n')
  })

  it.each([
    ['(missing)(console.log(1));', 'not defined'],
    ['(a)(console.log(1)); let a = 0;', 'before initialization'],
    ['const a = null; (a.push)(console.log(1));', 'Cannot read properties'],
    ['const a = []; (a?.push)(console.log(1));', 'optional chaining'],
  ])('stops before arguments when resolving %s', (code, message) => {
    const result = run(parser, code)
    expect(result.stdout).toBe('')
    expect(result.error?.message).toContain(message)
  })

  it('still identifies unsupported array methods', () => {
    const result = run(parser, 'const a = []; (a.map)(console.log(1));')
    expect(result.error?.message).toContain('Unsupported: array method .map')
    expect(result.stdout).toBe('1\n')
  })

  it.each([['push', '0'], ['pop', 'undefined']])('honors an own %s property after evaluating nested arguments', (method, value) => {
    const result = run(parser, `
      const a = [7];
      const alias = a;
      alias["${method}"] = ${value};
      function tick(n) { console.log(n); return n; }
      a.${method}(tick(1), tick(2));
    `)
    expect(result.stdout).toBe('1\n2\n')
    expect(result.error).toMatchObject({ kind: 'type', line: 6, message: `a.${method} is not a function` })
    expect(toPlain(result.context, getVar(result.context, 'a'))).toEqual([7])
  })

  it.each(['x', 'x.push'])('evaluates arguments before rejecting a non-callable %s', (callee) => {
    const result = run(parser, `const x = { push: null }; let i = 0; ${callee}(i++);`)
    expect(result.error).toMatchObject({ kind: 'type', message: `${callee} is not a function` })
    expect(getVar(result.context, 'i')).toBe(1)
  })

  it('stops at the first failing argument even if the callee is not callable', () => {
    const result = run(parser, 'const x = { push: 0 }; let i = 0; x.push(i++, missing(), i++);')
    expect(result.error?.message).toBe('missing is not defined')
    expect(getVar(result.context, 'i')).toBe(1)
  })

  it('stops before arguments if reading the callee fails', () => {
    const result = run(parser, 'let i = 0; const x = null; x.push(i++);')
    expect(result.error?.message).toContain('Cannot read properties of null')
    expect(getVar(result.context, 'i')).toBe(0)
  })
})

describe('array mutation semantics', () => {
  it('evaluates all push and pop arguments before changing the array', () => {
    const result = run(parser, 'const a = [1]; a.push(2, a.length); console.log(a); let i = 0; a.pop(i++); console.log(i);')
    expect(result.stdout).toBe('[1, 2, 1]\n1\n')
  })

  it('keeps null distinct from an empty array slot in the terminal', () => {
    expect(run(parser, 'console.log([null, undefined]);').stdout).toBe('[null, undefined]\n')
  })

  it('preserves null when popping an element', () => {
    const result = run(parser, 'const a = [null]; const value = a.pop(); console.log(value, a.length, a.pop());')
    expect(result.error).toBeNull()
    expect(result.stdout).toBe('null 0 undefined\n')
    expect(getVar(result.context, 'value')).toBeNull()
  })

  it('joins sparse values using the logical gaps, including leading and trailing holes', () => {
    const result = run(parser, `const a = [, 7, , null, 9, , ]; a.length = 8; console.log('a=' + a);`)
    expect(result.error).toBeNull()
    expect(result.stdout).toBe('a=,7,,,9,,,\n')
    const huge = run(parser, `const a = []; a[1000000] = 7; console.log('a=' + a);`)
    expect(huge.error?.message).toBe('Array too long to convert to a string')
  })

  it('removes truncated elements and creates holes when length grows again', () => {
    const result = run(parser, 'const a = [1, 2, 3]; a.length = 1; a.length = 3; console.log(a[0], a[1], a[2], a.length);')
    expect(result.error).toBeNull()
    expect(result.stdout).toBe('1 undefined undefined 3\n')
    expect(toPlain(result.context, getVar(result.context, 'a'))).toEqual([1, '<none>', '<none>'])
  })

  it('converts valid primitive length values before storing them', () => {
    const result = run(parser, 'const a = [1, 2]; a.length = "1"; console.log(a.length); a.length = null; console.log(a.length, a[0]);')
    expect(result.error).toBeNull()
    expect(result.stdout).toBe('1\n0 undefined\n')
  })

  it('routes computed and compound length assignments through truncation', () => {
    const result = run(parser, 'const a = [1, 2, 3]; a["length"] -= 1; a.length--; console.log(a.length, a[1], a[2]);')
    expect(result.error).toBeNull()
    expect(result.stdout).toBe('1 undefined undefined\n')
  })

  it('keeps named numeric-looking properties when truncating indices', () => {
    const result = run(parser, 'const a = [1, 2]; a["01"] = 9; a["4294967295"] = 8; a.length = 0; console.log(a["01"], a["4294967295"], a[1], a.length);')
    expect(result.error).toBeNull()
    expect(result.stdout).toBe('9 8 undefined 0\n')
  })

  it.each(['-1', '1.5', '4294967296', '1 / 0', 'undefined', '"bad"'])('rejects invalid length %s without changing the array', (value) => {
    const result = run(parser, `const a = [1, 2];\na.length = ${value};`)
    expect(result.error?.message).toBe('Invalid array length')
    expect(result.error?.line).toBe(2)
    expect(toPlain(result.context, getVar(result.context, 'a'))).toEqual([1, 2])
  })
})

describe('unsupported constructs name the rejected feature', () => {
  const cases: Array<[label: string, code: string, needle: string]> = [
    ['arrow function', 'let f = () => 1;', 'arrow function'],
    ['class methods', 'class Foo { method() {} }', 'class methods'],
    ['template string', 'let s = `hello`;', 'template string'],
    ['== operator', 'let b = 1 == 1;', '== operator'],
    ['!= operator', 'let b = 1 != 2;', '!= operator'],
    ['try/catch', 'try { let x = 1; } catch (e) { let y = 2; }', 'try/catch'],
    ['for-of', 'let a = [1]; for (let x of a) { let y = x; }', 'for-in / for-of loop'],
    ['bitwise and', 'let b = 3 & 1;', '& operator'],
  ]
  for (const [label, code, needle] of cases) {
    it(`rejects ${label} with a naming error`, () => {
      const res = run(parser, code)
      expect(res.error).not.toBeNull()
      expect(res.error!.message).toContain('Unsupported')
      expect(res.error!.message).toContain(needle)
    })
  }

  it('steers == toward === in the message', () => {
    const res = run(parser, 'let b = 1 == 1;')
    expect(res.error!.message).toContain('===')
  })
})

describe('stepping exposes context surface', () => {
  it('tracks stepCount, currentNode line, halted, and stdout per the contract', () => {
    const res = run(parser, 'let a = 1;\nlet b = 2;\nconsole.log(a + b);')
    expect(res.context.halted).toBe(true)
    expect(res.context.stepCount).toBeGreaterThan(0)
    expect(res.stdout).toBe('3\n')
    // currentNode is the last statement executed (the console.log line).
    expect(res.context.currentNode?.startPosition.row).toBe(2)
    // global frame is id 0; a and b live in globals
    expect(res.context.frames[0].frameId).toBe(0)
    expect(res.context.globals.has('a')).toBe(true)
  })
})
