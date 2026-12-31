import type { SourceRange } from '~/language-support/contract/source'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { shallowRef } from 'vue'
import { Language, Parser } from 'web-tree-sitter'
import { useCppAdapter } from '../adapter'
import { useCppInterpreter } from '../runtime'
import { createCppSource } from '../source'

let parser: Parser
beforeAll(async () => {
  await Parser.init()
  parser = new Parser()
  parser.setLanguage(await Language.load('src/languages/cpp/assets/grammar.wasm'))
})
afterAll(() => parser.delete())

function program(text: string) {
  const tree = parser.parse(text)!
  const cpp = useCppInterpreter(shallowRef(tree))
  const adapter = useCppAdapter(cpp)
  const source = createCppSource(adapter, cpp)
  adapter.init()
  function step() {
    adapter.step()
    expect(adapter.state.error).toBeNull()
    const { reads, writes } = source.statement()
    const addresses = (targets: typeof reads) => targets.map(target => target.kind === 'byte' ? target.address : -1)
    return { reads: addresses(reads), writes: addresses(writes) }
  }
  function address(name: string) {
    return adapter.values!.roots().find(node => node.varName === name)!.loc.address!
  }
  function highlights() {
    const { reads, writes } = source.current().accesses!
    const lines = text.split('\n')
    const operand = (r: SourceRange) => lines[r.startLine - 1].slice(r.startColumn - 1, r.endColumn - 1)
    return { reads: reads.map(operand), writes: writes.map(operand) }
  }
  function dispose() {
    adapter.dispose()
    tree.delete()
  }
  return { adapter, cpp, source, step, address, highlights, dispose }
}

describe('c++ source lens', () => {
  it('reads the pointer once and writes only the slot selected by a boolean', async ({ onTestFinished }) => {
    const p = program(`int main() {
      int a[2], i = 1;
      int *ptr = a;
      ptr[i && true] = 7;
    }`)
    onTestFinished(p.dispose)
    p.step()
    p.step()
    const slot = p.address('a') + 4
    const access = { reads: [p.address('ptr'), p.address('i')], writes: [slot] }
    expect(p.step()).toEqual(access)
    expect(p.adapter.values!.at(slot)?.display).toBe('7')
    await p.adapter.history!.seek(2)
    expect(p.step()).toEqual(access)
  })

  it('shows a single literal target for aliases and slices, with its own source range', async ({ onTestFinished }) => {
    const p = program(`int main() {
  const char *s = "hi";
  const char *t = s + 1;
  printf("%s", t);
  s = nullptr;
  t = nullptr;
}`)
    onTestFinished(p.dispose)
    const values = p.adapter.values!
    p.step()
    p.step()
    p.step()
    const literal = values.roots().find(root => root.varName === null)!
    expect(values.roots()).toHaveLength(3)
    expect(literal).toMatchObject({ kind: 'array', scope: 'global', size: 3, varName: null })
    expect(literal.children().map(c => c.scalar)).toEqual([104, 105, 0].map(value => ({ tag: 'char', value })))
    expect(p.adapter.symbols!.nameAt(literal.loc.address!)).toBeNull()
    expect(values.pointers()).toHaveLength(2)
    for (const edge of values.pointers()) {
      expect(edge.from.pointer!.targetRoot).toBe(literal)
      expect(values.at(edge.to)?.root).toBe(literal)
      expect(p.source.occurrences(edge.to)).toEqual([{ startLine: 2, startColumn: 19, endLine: 2, endColumn: 23 }])
    }
    p.step()
    expect(values.roots()).toHaveLength(3)
    p.step()
    expect(values.roots()).toHaveLength(2)
    await p.adapter.history!.seek(3)
    expect(values.roots().map(root => root.loc.key)).toContain(literal.loc.key)
    expect(values.pointers().every(edge => !edge.dangling)).toBe(true)
    expect(p.adapter.state.stdout).toBe('i')
  })

  it('traces C string reads up to and including the terminator, also for slices and formats', ({ onTestFinished }) => {
    const p = program(`int main() {
      char a[8] = "hi";
      char *s = a;
      cout << s;
      printf("%s", s + 1);
      cout << a;
    }`)
    onTestFinished(p.dispose)
    p.step()
    p.step()
    const a = p.address('a')
    const s = p.address('s')
    const bytes = (address: number, length: number) => ({ kind: 'byte', address, length })
    p.step()
    expect(p.adapter.lastStep.value.reads).toEqual([bytes(s, 4), bytes(a, 3)])
    expect(p.source.statement().reads).toEqual([bytes(s, 1), bytes(a, 3)])
    expect(p.source.current().accesses?.reads).toHaveLength(1)
    p.step()
    const format = [...p.cpp.context.stringLiterals.values()][0].base
    expect(p.adapter.lastStep.value.reads).toEqual([bytes(s, 4), bytes(format, 3), bytes(a + 1, 2)])
    expect(p.source.statement().reads).toContainEqual(bytes(a + 1, 2))
    p.step()
    expect(p.adapter.lastStep.value.reads).toEqual([bytes(a, 3)])
    expect(p.adapter.state.stdout).toBe('hiihi')
  })

  it('keeps a failed unterminated scan inside its allocation and publishes the bytes examined', ({ onTestFinished }) => {
    const p = program('int main() { char a[1]; a[0] = \'z\'; char end = 0; char *s = a; cout << s; }')
    onTestFinished(p.dispose)
    for (let i = 0; i < 4; i++) p.step()
    const a = p.address('a')
    const s = p.address('s')
    p.adapter.step()
    expect(p.adapter.state.error?.message).toMatch(/unterminated/i)
    expect(p.adapter.lastStep.value.reads).toEqual([
      { kind: 'byte', address: s, length: 4 },
      { kind: 'byte', address: a, length: 1 },
    ])
  })

  it('separates global, caller, parameter and block bindings with the same name', ({ onTestFinished }) => {
    const p = program(`int x = 99;
int read() { return x; }
int f(int x) {
  x++;
  { int x = 2;
    x++; }
  return x;
}
int main() {
  int x = 5;
  return f(x);
}`)
    onTestFinished(p.dispose)
    p.step()
    p.step()
    p.step()
    const roots = p.adapter.values!.roots().filter(node => node.varName === 'x')
    expect(roots).toHaveLength(4)
    const lines = roots.map(root => p.source.occurrences(root.loc).map(range => range.startLine))
    expect(lines).toEqual([[5, 6], [3, 4, 7], [10, 11], [1, 2]])
  })

  it('highlights the failing dereference including the operator', ({ onTestFinished }) => {
    const code = 'int main() { int *p = nullptr; return *p; }'
    const p = program(code)
    onTestFinished(p.dispose)
    p.step()
    p.adapter.step()
    const at = p.adapter.state.error?.at
    const column = code.lastIndexOf('*p') + 1
    expect(at).toEqual({ line: 1, column, length: 2 })
    expect(p.source.errorRange(at!)).toEqual({ startLine: 1, startColumn: column, endLine: 1, endColumn: column + 2 })
  })

  it.for(['for (;;) {}', 'do { continue; } while (true);'])('can pause every iteration of %s', (loop, { onTestFinished }) => {
    const p = program(`int main() { ${loop} }`)
    onTestFinished(p.dispose)
    for (let i = 0; i < 5; i++) {
      p.step()
      expect(p.adapter.state.halted).toBe(false)
      expect(p.cpp.context.currentNode?.text).toBe(loop.startsWith('for') ? 'for' : '(true)')
      expect(p.cpp.context.envStack).toHaveLength(1)
    }
  })

  it('evaluates side effects once when dereferencing a subscript', ({ onTestFinished }) => {
    const p = program('int main() { int x = 3; int *a[2]; a[0] = &x; int i = 0; int y = *a[i++]; }')
    onTestFinished(p.dispose)
    for (let i = 0; i < 5; i++) p.step()
    expect(p.cpp.context.memory.readScalar(p.address('i'), 'int')).toBe(1)
    expect(p.cpp.context.memory.readScalar(p.address('y'), 'int')).toBe(3)
  })

  it('allows a function in an index to pause before the subscript assignment', ({ onTestFinished }) => {
    const p = program('int index(int x) { return x; } int main() { int a[2]; a[index(1)] = 7; }')
    onTestFinished(p.dispose)
    p.step()
    const a = p.address('a')
    p.step()
    expect(p.cpp.context.currentNode?.text).toBe('return x;')
    expect(p.step().writes).toEqual([a + 4])
  })

  it('records the evaluated index, compound assignment and same-value stores', ({ onTestFinished }) => {
    const p = program('int main() { int a[3]; int i = 0; a[i++] += 2; i = 1; }')
    onTestFinished(p.dispose)
    p.step()
    p.step()
    const a = p.address('a')
    const i = p.address('i')
    expect(p.step()).toEqual({ reads: [i, a], writes: [i, a] })
    expect(p.source.current().accesses?.writes).toHaveLength(3)
    expect(p.cpp.context.memory.readScalar(i, 'int')).toBe(1)
    expect(p.cpp.context.memory.readScalar(a, 'int')).toBe(2)
    expect(p.step()).toEqual({ reads: [], writes: [i] })
    expect(p.adapter.lastStep.value.changes).toEqual([])
    expect(p.adapter.lastStep.value.writes).toEqual([{ kind: 'byte', address: i, length: 4 }])
  })

  it('updates a parenthesized target once and distinguishes pointer reads from writes', ({ onTestFinished }) => {
    const p = program('int main() { int n = 4; int *p = &n; cout << (*p)++; cout << ++(/* target */ *p); }')
    onTestFinished(p.dispose)
    p.step()
    p.step()
    const n = p.address('n')
    const pointer = p.address('p')
    for (const output of ['4', '46']) {
      expect(p.step()).toEqual({ reads: [pointer, n], writes: [n] })
      expect(p.highlights()).toEqual({ reads: ['p', '*'], writes: ['*'] })
      expect(p.adapter.state.stdout).toBe(output)
    }
    expect(p.cpp.context.memory.readScalar(n, 'int')).toBe(6)
  })

  it('underlines the grouped subscript and reads only the selected element after array decay', async ({ onTestFinished }) => {
    const p = program(`int main() {
      int a[2], i = 1;
      ((a[i])) = 42;
      int *ptr = a;
      cout << (a + 1)[0];
    }`)
    onTestFinished(p.dispose)
    p.step()
    const address = p.address('a') + 4
    expect(p.step()).toEqual({ reads: [p.address('i')], writes: [address] })
    expect(p.highlights()).toEqual({ reads: ['i'], writes: ['[', ']'] })
    p.step()
    expect(p.adapter.lastStep.value.reads).toEqual([])
    const read = () => {
      expect(p.step()).toEqual({ reads: [address], writes: [] })
      expect(p.adapter.lastStep.value.reads).toEqual([{ kind: 'byte', address, length: 4 }])
      expect(p.adapter.state.stdout).toBe('42')
    }
    read()
    await p.adapter.history!.seek(3)
    read()
  })

  it('keeps a nested field distinct from the enclosing field at the same base address', ({ onTestFinished }) => {
    const p = program(`struct Cell { int x; };
    struct Box { Cell first[2]; int x; };
    int main() {
      Box box;
      box.x = 5;
      Cell *p = box.first;
      ((p++)->x) = 7;
      cout << box.x << ' ' << box.first[0].x << ' ' << (p - box.first);
    }`)
    onTestFinished(p.dispose)
    for (let i = 0; i < 3; i++) p.step()
    const ptr = p.address('p')
    expect(p.step()).toEqual({ reads: [ptr], writes: [ptr, p.address('box')] })
    expect(p.highlights()).toEqual({ reads: ['p'], writes: ['p', 'x'] })
    p.step()
    expect(p.adapter.state.stdout).toBe('5 7 1')
  })

  it('keeps an end pointer separate from a live neighbor when stored, copied and replayed', async ({ onTestFinished }) => {
    const p = program(`int main() {
      int a[2];
      int neighbor = 97;
      int *end = &a[2];
      int *copy = end;
      copy[-1] = 7;
      *copy = 42;
    }`)
    onTestFinished(p.dispose)
    for (let i = 0; i < 4; i++) p.step()
    const neighbor = p.address('neighbor')
    const copy = p.adapter.values!.at(p.address('copy'))!.pointer!
    expect(copy).toMatchObject({ raw: neighbor, targetRoot: null })
    expect(p.adapter.values!.at(copy.target)).toBeNull()
    expect(p.adapter.values!.at(neighbor)?.display).toBe('97')
    expect(p.adapter.values!.pointers()).toEqual([])
    expect(p.step()).toEqual({ reads: [p.address('copy')], writes: [p.address('a') + 4] })
    const fail = () => {
      p.adapter.step()
      expect(p.adapter.state.error).toMatchObject({ message: expect.stringMatching(/bounds/i), at: { line: 7, length: 5 } })
      expect(p.adapter.lastStep.value.writes).toEqual([])
      expect(p.cpp.context.memory.readScalar(neighbor, 'int')).toBe(97)
    }
    fail()
    await p.adapter.history!.seek(5)
    fail()
  })

  it('uses the computed pointer once when writing through a dereference', ({ onTestFinished }) => {
    const p = program('int main() { int a[3]; int *p = a; a[1] = 5; *p++ = 4; *(p + 1) = 8; (*p) += 3; }')
    onTestFinished(p.dispose)
    p.step()
    p.step()
    const a = p.address('a')
    const pointer = p.address('p')
    expect(p.step()).toEqual({ reads: [], writes: [a + 4] })
    expect(p.step()).toEqual({ reads: [pointer], writes: [pointer, a] })
    expect(p.step()).toEqual({ reads: [pointer], writes: [a + 8] })
    expect(p.step()).toEqual({ reads: [pointer, a + 4], writes: [a + 4] })
    expect([0, 4, 8].map(offset => p.cpp.context.memory.readScalar(a + offset, 'int'))).toEqual([4, 8, 8])
  })

  it('writes through the original pointer when member access increments it', ({ onTestFinished }) => {
    const p = program('struct Cell { int x; }; int main() { Cell a[2]; Cell *p = a; (p++)->x = 5; p->x = 9; }')
    onTestFinished(p.dispose)
    p.step()
    p.step()
    const a = p.address('a')
    const pointer = p.address('p')
    expect(p.step()).toEqual({ reads: [pointer], writes: [pointer, a] })
    expect(p.step()).toEqual({ reads: [pointer], writes: [a + 4] })
  })

  it('keeps computed subscripts on the correct element and advances each operand once', ({ onTestFinished }) => {
    const p = program('int main() { int a[3]; int *p = a; int i = 0; (p + 1)[i++] = 12; (p++)[0] = 5; }')
    onTestFinished(p.dispose)
    p.step()
    p.step()
    p.step()
    const a = p.address('a')
    const i = p.address('i')
    const pointer = p.address('p')
    expect(p.step()).toEqual({ reads: [pointer, i], writes: [i, a + 4] })
    expect(p.step()).toEqual({ reads: [pointer], writes: [pointer, a] })
    expect(p.cpp.context.memory.readScalar(i, 'int')).toBe(1)
    expect(p.cpp.context.memory.readScalar(pointer, { type: 'pointer', to: 'int' })).toBe(a + 4)
  })

  it('checks the indexed element when indexing back from one past an array', ({ onTestFinished }) => {
    const p = program('int main() { int a[2]; a[1] = 7; { int neighbor = 9; } int *end = a + 2; end[-1] += 3; cout << end[-1]; }')
    onTestFinished(p.dispose)
    for (let i = 0; i < 6; i++)
      p.step()
    expect(p.adapter.state.stdout).toBe('10')
  })

  it('evaluates an assigned divisor once without tracing a read of the destination', ({ onTestFinished }) => {
    const p = program('int main() { int a[2], i = 0; double d = 2.5; cout << 7 / (a[i++] = d++); }')
    onTestFinished(p.dispose)
    p.step()
    p.step()
    const a = p.address('a')
    const i = p.address('i')
    const d = p.address('d')
    expect(p.step()).toEqual({ reads: [d, i], writes: [d, i, a] })
    expect(p.cpp.context.memory.readScalar(i, 'int')).toBe(1)
    expect(p.cpp.context.memory.readScalar(d, 'double')).toBe(3.5)
    expect(p.adapter.state.stdout).toBe('3')
  })

  it('traces the pointer read separately from the target write and skips short circuits', ({ onTestFinished }) => {
    const p = program('int main() { int n = 1; int* ptr = &n; *ptr = 4; false && n++; (*ptr); }')
    onTestFinished(p.dispose)
    p.step()
    p.step()
    const n = p.address('n')
    const ptr = p.address('ptr')
    expect(p.step()).toEqual({ reads: [ptr], writes: [n] })
    expect(p.step()).toEqual({ reads: [], writes: [] })
    expect(p.step()).toEqual({ reads: [ptr, n], writes: [] })
  })

  it('keeps argument reads with their caller across nested steps', ({ onTestFinished }) => {
    const p = program('int inc(int x) { return x + 1; } int main() { int n = 2; int out = inc(n); }')
    onTestFinished(p.dispose)
    p.step()
    const n = p.address('n')
    const first = p.step()
    expect(first.reads).toEqual([p.address('x')])
    expect(p.step()).toEqual({ reads: [n], writes: [p.address('out')] })
  })

  it('releases block locals on continue and break and expires the for-loop initializer', ({ onTestFinished }) => {
    const p = program('int main() { int done = 0; for (int i = 0; i < 3; i++) { int temp = i; if (i == 0) continue; break; } done = 1; }')
    onTestFinished(p.dispose)
    for (let i = 0; i < 24 && p.cpp.context.currentNode?.text !== 'done = 1;'; i++)
      p.step()
    expect(p.cpp.context.currentNode?.text).toBe('done = 1;')
    expect(p.adapter.values!.roots().filter(root => root.live).map(root => root.varName)).toEqual(['done'])
  })

  it('returns plain ranges and paused targets independently of completed effects', () => {
    const tree = parser.parse('int main() { int x = 1; x = x + 2; return x; }')!
    const cpp = useCppInterpreter(shallowRef(tree))
    const adapter = useCppAdapter(cpp)
    const source = createCppSource(adapter, cpp)
    adapter.init()
    for (let i = 0; i < 5 && !adapter.values!.roots().some(root => root.varName === 'x'); i++)
      adapter.step()
    const variable = adapter.values!.roots().find(root => root.varName === 'x')!
    expect(variable).toBeDefined()
    const ranges = source.occurrences(variable.loc)
    expect(ranges).toHaveLength(4)
    expect(ranges.every(range => Object.keys(range).sort().join(',') === 'endColumn,endLine,startColumn,startLine')).toBe(true)
    expect(source.current().availability).toBe('user')
    expect(source.statement().writes).toEqual([{ kind: 'byte', address: variable.loc.address, length: 1 }])
    expect(source.statement().reads).toEqual([])
    adapter.step()
    expect(source.statement().reads).toEqual([{ kind: 'byte', address: variable.loc.address, length: 1 }])
    adapter.reset()
    expect(source.current()).toEqual({ availability: 'none', range: null })
    expect(source.statement()).toEqual({ reads: [], writes: [] })
    adapter.dispose()
    tree.delete()
  })
})
