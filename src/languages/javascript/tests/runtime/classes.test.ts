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

  it('rejects unsupported class values instead of reading a shadowed outer value', () => {
    const result = run(parser, 'const Box = 42; { class Box {} console.log(Box); }')
    expect(result.error?.message).toContain('Unsupported: class values')
    expect(result.stdout).toBe('')
  })
})
