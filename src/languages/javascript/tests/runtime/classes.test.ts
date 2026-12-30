import type { Parser } from 'web-tree-sitter'
import { beforeAll, describe, expect, it } from 'vitest'
import { getJsParser, getVar, run, toPlain } from './harness'

let parser: Parser
beforeAll(async () => {
  parser = await getJsParser()
})

describe('lexical class declarations', () => {
  it('restores the outer constructor when a shadowing block exits', () => {
    const result = run(parser, `
      class Box { constructor() { this.value = 1; } }
      let inner = null;
      {
        class Box { constructor() { this.value = 2; } }
        inner = new Box();
      }
      const outer = new Box();
      console.log(inner.value, outer.value);
    `)
    expect(result.error).toBeNull()
    expect(result.stdout).toBe('2 1\n')
    expect(toPlain(result.context, getVar(result.context, 'inner'))).toEqual({ value: 2 })
    expect(toPlain(result.context, getVar(result.context, 'outer'))).toEqual({ value: 1 })
  })

  it.each([
    '{ class Private {} const inner = new Private(); }\nnew Private();',
    'function make() { class Private {} return new Private(); }\nconst inner = make();\nnew Private();',
  ])('does not expose an exited scope\'s class: %s', (source) => {
    const result = run(parser, source)
    expect(result.error?.message).toBe('Private is not defined')
  })

  it('keeps classes local to their recursive call frames', () => {
    const result = run(parser, `
      class Box { constructor() { this.value = 100; } }
      function make(n) {
        class Box { constructor(value) { this.value = value; } }
        if (n > 0) make(n - 1);
        return new Box(n);
      }
      const local = make(3);
      const global = new Box();
      console.log(local.value, global.value);
    `)
    expect(result.error).toBeNull()
    expect(result.stdout).toBe('3 100\n')
  })

  it('does not expose a caller\'s block class to a global function', () => {
    const result = run(parser, `
      class Box { constructor() { this.value = 1; } }
      function make() { return new Box(); }
      { class Box { constructor() { this.value = 2; } } console.log(make().value); }
    `)
    expect(result.error).toBeNull()
    expect(result.stdout).toBe('1\n')
  })

  it('enforces the class temporal dead zone before its declaration executes', () => {
    const result = run(parser, 'class Box {}\n{ const tooEarly = new Box(); class Box {} }')
    expect(result.error?.message).toBe('Cannot access \'Box\' before initialization')
    expect(result.error?.line).toBe(2)
  })

  it('allows a class to shadow an outer value while rejecting a value as a constructor', () => {
    const result = run(parser, 'const Box = null;\n{ class Box {} const inner = new Box(); }\nnew Box();')
    expect(result.error?.message).toBe('Box is not a constructor')
    expect(result.error?.line).toBe(3)
  })

  it('does not bypass a local value that shadows a class', () => {
    const result = run(parser, 'class Box {}\n{ const Box = null; new Box(); }')
    expect(result.error?.message).toBe('Box is not a constructor')
    expect(result.error?.line).toBe(2)
  })

  it('evaluates arguments before rejecting a value that shadows a constructor', () => {
    const result = run(parser, `
      class Node {}
      const stack = [5, 8];
      {
        const Node = null;
        new Node(stack.pop(), /* next */ console.log(stack.length));
      }
    `)
    expect(result.error?.message).toBe('Node is not a constructor')
    expect(result.stdout).toBe('1\n')
    expect(toPlain(result.context, getVar(result.context, 'stack'))).toEqual([5])
  })

  it('stops at the first argument error but checks an uninitialized name first', () => {
    const badArg = run(parser, 'const Node = 0; new Node(missing, console.log(1));')
    expect(badArg.error?.message).toBe('missing is not defined')
    expect(badArg.stdout).toBe('')
    const early = run(parser, 'new Node(console.log(1)); const Node = 0;')
    expect(early.error?.message).toContain('before initialization')
    expect(early.stdout).toBe('')
  })

  it('resolves a grouped class and a grouped shadowing value before their arguments', () => {
    const result = run(parser, `
      class Box { constructor(x) { this.x = x; } }
      const box = new (/* class */ (Box))(7);
      { let Box = 0; new (Box)(console.log(box.x)); }
    `)
    expect(result.stdout).toBe('7\n')
    expect(result.error).toMatchObject({ kind: 'type', message: 'Box is not a constructor' })
  })

  it('lets a failing argument win when a function shadows a class', () => {
    const result = run(parser, 'class Node {} { function Node() {} new Node(console.log(1), missing, console.log(2)); }')
    expect(result.stdout).toBe('1\n')
    expect(result.error?.message).toBe('missing is not defined')
  })

  it('evaluates a grouped constructor expression once before its arguments', () => {
    const result = run(parser, 'function get() { console.log(1); return null; } new (get())(console.log(2));')
    expect(result.stdout).toBe('1\n2\n')
    expect(result.error?.kind).toBe('type')
  })

  it('reports unsupported function construction after arguments and before entering the function', () => {
    const result = run(parser, 'class Node {} { function Node() { console.log(2); } new (Node)(console.log(1)); }')
    expect(result.stdout).toBe('1\n')
    expect(result.error?.kind).toBe('unsupported')
    expect(result.error?.message).toContain('function constructor')
  })

  it.each([
    ['new (Missing)(console.log(1));', 'not defined'],
    ['new (Box)(console.log(1)); class Box {}', 'before initialization'],
    ['new (Box)(console.log(1)); let Box;', 'before initialization'],
  ])('stops at a failed grouped constructor lookup in %s', (code, message) => {
    const result = run(parser, code)
    expect(result.stdout).toBe('')
    expect(result.error?.message).toContain(message)
  })

  it('rejects unsupported class values instead of reading a shadowed outer value', () => {
    const result = run(parser, 'const Box = 42; { class Box {} console.log(Box); }')
    expect(result.error?.message).toContain('Unsupported: class values')
    expect(result.stdout).toBe('')
  })
})
