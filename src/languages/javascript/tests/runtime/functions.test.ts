import type { Parser } from 'web-tree-sitter'
import { beforeAll, describe, expect, it } from 'vitest'
import { JsInterpreterError } from '~/languages/javascript/runtime/types'
import { getJsParser, getVar, run, toPlain } from './harness'

let parser: Parser
beforeAll(async () => {
  parser = await getJsParser()
})

describe('basic calls', () => {
  it('passes args and returns a value', () => {
    const res = run(parser, 'function add(a, b) { return a + b; } let r = add(2, 3);')
    expect(res.error).toBeNull()
    expect(getVar(res.context, 'r')).toBe(5)
  })

  it('hoists function declarations (callable before their line)', () => {
    const res = run(parser, 'let r = add(2, 3);\nfunction add(a, b) { return a + b; }')
    expect(getVar(res.context, 'r')).toBe(5)
  })

  it('nests calls f(g(x))', () => {
    const res = run(parser, `
      function double(x) { return x * 2; }
      function inc(x) { return x + 1; }
      let r = double(inc(5));
    `)
    expect(getVar(res.context, 'r')).toBe(12)
  })

  it('lets one function call another (both global)', () => {
    const res = run(parser, `
      function square(n) { return n * n; }
      function sumSquares(a, b) { return square(a) + square(b); }
      let r = sumSquares(3, 4);
    `)
    expect(getVar(res.context, 'r')).toBe(25)
  })
})

describe('return semantics', () => {
  it('returns undefined when there is no return', () => {
    const res = run(parser, 'function f() { let x = 1; } let r = f();')
    expect(toPlain(res.context, getVar(res.context, 'r'))).toBe('undefined')
  })

  it('bare return yields undefined and exits early', () => {
    const res = run(parser, `
      function early(x) { if (x > 0) return; return "neg"; }
      let a = early(5);
      let b = early(-1);
    `)
    expect(toPlain(res.context, getVar(res.context, 'a'))).toBe('undefined')
    expect(getVar(res.context, 'b')).toBe('neg')
  })

  it.each(['\n', '\r', '\r\n', '\u2028', '\u2029', ' /* note */\n', ' /*\n*/'])('ends a return before a line break %j', (gap) => {
    const result = run(parser, `const xs = [1, 2]; function f() { return${gap}[xs.pop()]; } console.log(f(), xs.length);`)
    expect(result.error).toBeNull()
    expect(result.stdout).toBe('undefined 2\n')
  })

  it('keeps an expression that starts on the return line and continues below it', () => {
    const result = run(parser, 'function f() { return /* same */ (\n  42\n); } console.log(f());')
    expect(result.error).toBeNull()
    expect(result.stdout).toBe('42\n')
  })

  it('binds missing arguments to undefined', () => {
    const res = run(parser, 'function greet(name, greeting) { return greeting; } let g = greet("Bob");')
    expect(toPlain(res.context, getVar(res.context, 'g'))).toBe('undefined')
  })
})

describe('recursion (per-call frames)', () => {
  it('computes factorial recursively', () => {
    const res = run(parser, `
      function fact(n) {
        if (n <= 1) return 1;
        return n * fact(n - 1);
      }
      let f5 = fact(5);
    `)
    expect(getVar(res.context, 'f5')).toBe(120)
  })

  it('computes fibonacci with tree recursion (each call has its own n)', () => {
    const res = run(parser, `
      function fib(n) {
        if (n < 2) return n;
        return fib(n - 1) + fib(n - 2);
      }
      let f10 = fib(10);
    `)
    expect(getVar(res.context, 'f10')).toBe(55)
  })

  it('handles mutual recursion', () => {
    const res = run(parser, `
      function isEven(n) { if (n === 0) return true; return isOdd(n - 1); }
      function isOdd(n) { if (n === 0) return false; return isEven(n - 1); }
      let e = isEven(10);
      let o = isOdd(7);
    `)
    expect(getVar(res.context, 'e')).toBe(true)
    expect(getVar(res.context, 'o')).toBe(true)
  })

  it('sums 1..100 recursively', () => {
    const res = run(parser, `
      function sumTo(n) { if (n === 0) return 0; return n + sumTo(n - 1); }
      let s = sumTo(100);
    `)
    expect(getVar(res.context, 's')).toBe(5050)
  })
})

describe('flat scope model (NO closures)', () => {
  it('reports a lexical capture instead of reading or changing a same-named global', () => {
    const cases = [
      'function outer(x) { function inner() { return x; } return inner(); } console.log(outer(2));',
      '{ function update() { x++; } let x = 2; update(); }',
      'function make() { let x = 2; class Box { constructor() { this.value = x; } } return new Box(); } make();',
    ]
    for (const source of cases) {
      const result = run(parser, `let x = 1; ${source}`)
      expect(result.error?.kind).toBe('unsupported')
      expect(result.error?.message).toContain('x')
      expect(result.stdout).toBe('')
      expect(result.context.globals.get('x')?.value).toBe(1)
    }
  })

  it('allows global reads and parameter shadowing in a nested function', () => {
    const result = run(parser, `let base = 1;
      function outer(x) { function add(x) { return x + base; } return add(4); }
      console.log(outer(2));`)
    expect(result.error).toBeNull()
    expect(result.stdout).toBe('5\n')
  })

  it('lets a local constructor call its global factory recursively', () => {
    const result = run(parser, `
      function make(n) {
        class Link {
          constructor(value) {
            this.value = value;
            this.next = value > 0 ? make(value - 1) : null;
          }
        }
        return new Link(n);
      }
      console.log(make(2).next.value);
    `)
    expect(result.error).toBeNull()
    expect(result.stdout).toBe('1\n')
  })

  it('still rejects a capture when a parameter shadows the enclosing global function', () => {
    const result = run(parser, `
      function count(count) {
        function read() { return count; }
        return read();
      }
      count(3);
    `)
    expect(result.error?.kind).toBe('unsupported')
    expect(result.error?.message).toContain('closure over \'count\'')
  })

  it('resolves parameters, block declarations and uninitialized bindings before global functions', () => {
    const global = 'function answer() { return 1; }'
    expect(run(parser, `${global} function call(answer) { return answer(); } call(3);`).error?.message).toContain('answer is not a function')
    expect(run(parser, `${global} { answer(); const answer = 3; }`).error?.message).toContain('before initialization')
    const result = run(parser, `${global} { console.log(answer()); function answer() { return 2; } } console.log(answer());`)
    expect(result.error).toBeNull()
    expect(result.stdout).toBe('2\n1\n')
  })

  it('keeps functions inside their declaring scope and rejects undeclared inherited names', () => {
    for (const source of ['{ function local() {} } local();', 'toString();', 'constructor();'])
      expect(run(parser, source).error?.message).toContain('is not defined')
  })

  it('allows nested recursion without exposing the nested function globally', () => {
    const result = run(parser, `function outer() {
      function down(n) { if (n === 0) return 42; return down(n - 1); }
      return down(2);
    }
    console.log(outer());
    down(2);`)
    expect(result.stdout).toBe('42\n')
    expect(result.error?.message).toBe('down is not defined')
  })

  it('a callee CANNOT see the callers locals', () => {
    // `inner` is called from `outer`, but `local` is outer's local — a flat
    // scope chain (own frame + globals only) must NOT resolve it.
    const res = run(parser, `
      let result = "start";
      function inner() { result = local; }
      function outer() {
        let local = 42;
        inner();
      }
      outer();
    `)
    expect(res.error).not.toBeNull()
    expect(res.error!.message).toContain('local is not defined')
  })

  it('a callee CAN see globals', () => {
    const res = run(parser, `
      let g = 100;
      let seen = 0;
      function readGlobal() { seen = g; return g; }
      let r = readGlobal();
    `)
    expect(res.error).toBeNull()
    expect(getVar(res.context, 'seen')).toBe(100)
    expect(getVar(res.context, 'r')).toBe(100)
  })

  it('a local shadows a global inside the function only', () => {
    const res = run(parser, `
      let x = "global";
      function f() { let x = "local"; return x; }
      let inside = f();
      let outside = x;
    `)
    expect(getVar(res.context, 'inside')).toBe('local')
    expect(getVar(res.context, 'outside')).toBe('global')
  })
})

describe('objects passed by reference', () => {
  it('mutations through a param are visible to the caller (shared heap object)', () => {
    const res = run(parser, `
      function bump(obj) { obj.count = obj.count + 1; }
      let state = { count: 0 };
      bump(state);
      bump(state);
    `)
    expect(res.error).toBeNull()
    expect(toPlain(res.context, getVar(res.context, 'state'))).toEqual({ count: 2 })
  })
})

describe('recursion depth guard', () => {
  it('throws a JsInterpreterError WITH a line before a native RangeError on runaway recursion', () => {
    // Unbounded recursion. The interpreter's MAX_CALL_DEPTH guard must fire
    // first, producing a teachable error carrying the source line — NOT the
    // host engine's bare RangeError (no line, no interpreter context).
    const res = run(parser, 'function r(n) { return r(n + 1); }\nr(0);')
    expect(res.error).not.toBeNull()
    expect(res.error).toBeInstanceOf(JsInterpreterError)
    expect(res.error!.message).toContain('call stack')
    expect(typeof res.error!.line).toBe('number')
    expect(res.error!.line).toBeGreaterThan(0)
  })

  it('still allows genuinely deep (but finite) teaching recursion', () => {
    // sumTo(100) recurses ~100 frames — comfortably under the guard.
    const res = run(parser, `
      function sumTo(n) { if (n === 0) return 0; return n + sumTo(n - 1); }
      let s = sumTo(100);
    `)
    expect(res.error).toBeNull()
    expect(getVar(res.context, 's')).toBe(5050)
  })
})

describe('calling a non-function', () => {
  it('throws when calling an undeclared name', () => {
    const res = run(parser, 'nope();')
    expect(res.error!.message).toContain('nope is not defined')
  })

  it('throws when calling a non-function value', () => {
    const res = run(parser, 'let x = 5;\nx();')
    expect(res.error!.message).toContain('x is not a function')
    expect(res.error!.line).toBe(2)
  })
})
