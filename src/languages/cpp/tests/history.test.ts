import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { nextTick, shallowRef, watch } from 'vue'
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

function program(code: string) {
  const tree = parser.parse(code)!
  const release = vi.fn()
  const retain = vi.fn(() => release)
  const cpp = useCppInterpreter(shallowRef(tree), retain)
  const adapter = useCppAdapter(cpp)
  const source = createCppSource(adapter, cpp)
  const values = adapter.values!
  const memory = adapter.memory!
  adapter.init()
  return {
    adapter,
    source,
    memory,
    history: adapter.history!,
    retain,
    release,
    inspect() {
      const space = cpp.context.memory.space
      return {
        state: { ...adapter.state },
        source: source.current(),
        statement: source.statement(),
        effects: adapter.lastStep.value,
        events: adapter.recentEvents.value,
        allocations: [...space.allocations.values()].map(a => [a.base, a.size, a.region, a.dead]),
        bytes: [...space.buffer.entries()].filter(([, value]) => value),
        roots: values.roots().map(n => [n.loc.key, n.scope, n.label, n.display, source.occurrences(n.loc)]),
        pointers: values.pointers().map(e => [e.from.loc.key, e.to.key, e.dangling]),
      }
    },
    dispose() {
      adapter.dispose()
      tree.delete()
    },
  }
}

describe('c++ execution history', () => {
  it('replays a null delete and releases the selected allocation only once', async ({ onTestFinished }) => {
    const p = program(`int main() {
      int *items[2];
      items[0] = nullptr;
      items[1] = new int(7);
      int index = 0;
      delete items[index++];
      cout << index << *items[1];
      delete items[index++];
      cout << index;
    }`)
    onTestFinished(p.dispose)
    const { adapter, history } = p
    for (let i = 0; i < 6; i++)
      adapter.step()
    const live = p.inspect()
    expect(live.state.stdout).toBe('17')
    expect(live.allocations.filter(a => a[2] === 'heap').map(a => a[3])).toEqual([false])
    adapter.step()
    adapter.step()
    const deleted = p.inspect()
    expect(deleted.state.stdout).toBe('172')
    expect(deleted.allocations.filter(a => a[2] === 'heap').map(a => a[3])).toEqual([true])
    await history.seek(4)
    adapter.step()
    adapter.step()
    expect(p.inspect()).toEqual(live)
    adapter.step()
    adapter.step()
    expect(p.inspect()).toEqual(deleted)
  })

  it('points to the delete operand when a call returns a pointer to local storage', ({ onTestFinished }) => {
    const p = program(`int *identity(int *p) { return p; }
int main() {
  int value = 7;
  delete identity(&value);
}`)
    onTestFinished(p.dispose)
    const { adapter } = p
    for (let i = 0; i < 8 && !adapter.state.halted; i++)
      adapter.step()
    expect(adapter.state.error).toMatchObject({
      message: expect.stringMatching(/heap/i),
      at: { line: 4, column: 10, length: 16 },
    })
  })

  it('replays both calls of a grouped output chain in order', async ({ onTestFinished }) => {
    const p = program(`
      int calls = 0;
      int tick() { calls++; return calls; }
      int main() {
        (/* first */ cout << tick()) << tick() << calls;
      }
    `)
    onTestFinished(p.dispose)
    const { adapter, history } = p
    const states = [p.inspect()]
    while (!adapter.state.halted && states.length < 24) {
      adapter.step()
      states.push(p.inspect())
    }
    expect(adapter.state.error).toBeFalsy()
    expect(adapter.state.stdout).toBe('122')
    for (let i = states.length - 2; i >= 0; i--) {
      await history.seek(i)
      expect(p.inspect()).toEqual(states[i])
      adapter.step()
      expect(p.inspect()).toEqual(states[i + 1])
    }
  })

  it('replays only the guard and else helpers that ran past comments', async ({ onTestFinished }) => {
    const p = program(`
      int calls = 0;
      int read(int *p) { calls++; return *p; }
      int main() {
        int x = 7;
        int *p = nullptr;
        if (!p) cout << calls;
        else /* unreachable */ cout << read(p);
        p = &x;
        if (!p) cout << 0;
        else // valid pointer
          cout << read(p);
        cout << calls;
      }
    `)
    onTestFinished(p.dispose)
    const { adapter, history } = p
    while (!adapter.state.halted && history.position < 20)
      adapter.step()
    expect(adapter.state.stdout).toBe('071')
    const completed = p.inspect()
    const end = history.position
    await history.seek(4)
    expect(adapter.state.stdout).toBe('0')
    for (let i = 4; i < end; i++)
      adapter.step()
    expect(p.inspect()).toEqual(completed)
  })

  it('replays a guarded dereference and only the increments that ran', async ({ onTestFinished }) => {
    const p = program(`int main() {
      int n = 3;
      int *p = nullptr;
      cout << (p && ++n) << (!p || *p);
      p = &n;
      cout << (p && ++n) << ' ' << n;
    }`)
    onTestFinished(p.dispose)
    const { adapter, history } = p
    for (let i = 0; i < 3; i++)
      adapter.step()
    const guarded = p.inspect()
    expect(guarded.state.stdout).toBe('01')
    adapter.step()
    adapter.step()
    const advanced = p.inspect()
    expect(advanced.state.stdout).toBe('011 4')
    await history.seek(3)
    expect(p.inspect()).toEqual(guarded)
    adapter.step()
    adapter.step()
    expect(p.inspect()).toEqual(advanced)
  })

  it('keeps a by-value struct separate while its pointer still reaches the caller', async ({ onTestFinished }) => {
    const p = program(`struct Item { int count; int *out; };
int increment() { breakpoint(); return 1; }
int change(Item item, int by) {
  item.count += by;
  *item.out = item.count;
  return item.count;
}
int main() {
  int written = 0;
  Item original;
  original.count = 7;
  original.out = &written;
  int result = change(original, increment());
  cout << result << ' ' << original.count << ' ' << written;
}`)
    onTestFinished(p.dispose)
    const { adapter, history } = p
    const before = p.inspect()
    while (!adapter.state.halted && history.position < 20) {
      if (adapter.step().hitBreakpoint)
        p.memory.setEndianness!('be')
    }
    expect(p.memory.currentEndianness).toBe('be')
    expect(adapter.state.error).toBeNull()
    expect(adapter.state.stdout).toBe('8 7 8')
    const done = p.inspect()
    expect(before.allocations.some(a => a[2] === 'stack')).toBe(false)
    expect(done.allocations.some(a => a[2] === 'stack' && !a[3])).toBe(false)
    const end = history.position
    await history.seek(4)
    for (let i = 4; i < end; i++)
      adapter.step()
    expect(p.inspect()).toEqual(done)
  })

  it('replays edits to a returned copy without changing its source', async ({ onTestFinished }) => {
    const p = program(`struct Pair { int x; int y; };
Pair change(Pair a) {
  a.x++;
  return a;
}
int main() {
  Pair a;
  a.x = 7;
  a.y = 2;
  Pair b = change(a);
  Pair c;
  c = b;
  c.y++;
  cout << a.x << ' ' << b.x << ' ' << b.y << ' ' << c.y;
}`)
    onTestFinished(p.dispose)
    const { adapter, history } = p
    const states = [p.inspect()]
    while (!adapter.state.halted && history.position < 30) {
      adapter.step()
      states.push(p.inspect())
    }
    expect(adapter.state.error).toBeNull()
    expect(adapter.state.stdout).toBe('7 8 2 3')
    for (let i = states.length - 2; i >= 0; i--) {
      await history.seek(i)
      expect(p.inspect()).toEqual(states[i])
      adapter.step()
      expect(p.inspect()).toEqual(states[i + 1])
    }
  })

  it('does not allocate a struct parameter if another argument fails', async ({ onTestFinished }) => {
    const p = program(`struct Item { int count; };
int sum(Item item, int n) { return item.count + n; }
int main() {
  Item a;
  a.count = 7;
  cout << sum(a, missing());
}`)
    onTestFinished(p.dispose)
    const { adapter, history } = p
    adapter.step()
    adapter.step()
    const before = p.inspect()
    adapter.step()
    expect(adapter.state.error?.message).toBe('Function missing not found')
    expect(p.inspect().allocations).toEqual(before.allocations)
    await history.seek(2)
    expect(p.inspect()).toEqual(before)
  })

  it('replays a conditional character without reading the skipped string or advancing its index', async ({ onTestFinished }) => {
    const p = program(`int main() {
      int i = 0;
      cout << (true ? 'Y' : "No"[i++]);
      cout << (false ? "Up"[i++] : "es"[i++]) << ' ' << i;
    }`)
    onTestFinished(p.dispose)
    const { adapter, history } = p
    for (let i = 0; i < 3; i++)
      adapter.step()
    const first = p.inspect()
    expect(first.state.stdout).toBe('Y')
    adapter.step()
    adapter.step()
    const both = p.inspect()
    expect(both.state.stdout).toBe('Ye 1')
    await history.seek(3)
    expect(p.inspect()).toEqual(first)
    adapter.step()
    adapter.step()
    expect(p.inspect()).toEqual(both)
  })

  it('replays a pending UTF-8 character without duplicating its output event', async ({ onTestFinished }) => {
    const p = program(`int main() {
      const char *word = "café";
      int bytes = printf("caf%c", word[3]);
      bytes += printf("%c", word[4]);
      cout << " " << bytes << endl;
    }`)
    onTestFinished(p.dispose)
    const { adapter, history } = p
    adapter.step()
    adapter.step()
    const prefix = p.inspect()
    expect(prefix.state.stdout).toBe('caf')
    adapter.step()
    adapter.step()
    const complete = p.inspect()
    expect(complete.state.stdout).toBe('café 5\n')
    expect(complete.events.filter(e => e.kind === 'stdout').map(e => e.text))
      .toEqual(['caf', 'é', ' 5\n'])
    await history.seek(2)
    expect(p.inspect()).toEqual(prefix)
    adapter.step()
    adapter.step()
    expect(p.inspect()).toEqual(complete)
  })

  it('flushes an incomplete byte sequence before reporting a runtime error', async ({ onTestFinished }) => {
    const p = program(String.raw`int main() {
      int *ptr = nullptr;
      cout << "ok\xf0\x9f";
      cout << *ptr;
    }`)
    onTestFinished(p.dispose)
    const { adapter, history } = p
    adapter.step()
    adapter.step()
    expect(adapter.state.stdout).toBe('ok')
    expect(adapter.step().done).toBe(true)
    expect(adapter.state.stdout).toBe('ok\uFFFD')
    const failed = p.inspect()
    expect(failed.events.slice(-2)).toMatchObject([{ kind: 'stdout', text: '\uFFFD' }, { kind: 'error' }])
    await history.seek(2)
    expect(adapter.state.stdout).toBe('ok')
    adapter.step()
    expect(p.inspect()).toEqual(failed)
  })

  it('restores stdout, literal pointers and events without duplicating output on resume', async ({ onTestFinished }) => {
    const p = program(String.raw`int main() {
      const char *label = "value";
      cout << label << endl;
      printf("%s = %d\n", label, 7);
    }`)
    onTestFinished(p.dispose)
    const { adapter, history } = p
    adapter.step()
    const before = p.inspect()
    adapter.step()
    const first = p.inspect()
    expect(first.state.stdout).toBe('value\n')
    adapter.step()
    const both = p.inspect()
    expect(both.state.stdout).toBe('value\nvalue = 7\n')
    await history.seek(2)
    expect(p.inspect()).toEqual(first)
    adapter.step()
    expect(p.inspect()).toEqual(both)
    await history.seek(1)
    expect(p.inspect()).toEqual(before)
    expect(adapter.state.stdout).toBe('')
    await history.seek(0)
    expect(adapter.recentEvents.value.map(e => e.kind)).toEqual(['step'])
    await history.seek(3)
    expect(p.inspect()).toEqual(both)
  })

  it('restores calls, pointer targets, freed allocations, breakpoints and the final return', async ({ onTestFinished }) => {
    const p = program(`struct Node { int value; Node *next; };
int inc(int *v) {
  *v = *v + 1;
  breakpoint();
  return *v;
}
int main() {
  Node *head = new Node;
  head->value = 41;
  Node *alias = head;
  int result = inc(&alias->value);
  delete head;
  breakpoint();
  return result;
}`)
    onTestFinished(p.dispose)
    const { adapter, history } = p
    const states = [p.inspect()]
    const results = []
    while (!adapter.state.halted && states.length < 50) {
      results.push(adapter.step())
      expect(adapter.state.error).toBeNull()
      expect(history.position).toBe(states.length)
      states.push(p.inspect())
    }
    expect(adapter.state.halted).toBe(true)
    expect(results.filter(result => result.hitBreakpoint)).toHaveLength(2)
    expect(states.some(state => state.pointers.some(edge => edge[2]))).toBe(true)
    expect(states.some(state => state.roots.some(root => root[1] === 'caller'))).toBe(true)
    for (let target = states.length - 2; target >= 0; target--) {
      const version = adapter.version.value
      await history.seek(target)
      await nextTick()
      expect(adapter.version.value).toBe(version + 1)
      expect(history.position).toBe(target)
      expect(p.inspect()).toEqual(states[target])
      expect(adapter.step()).toEqual(results[target])
      expect(p.inspect()).toEqual(states[target + 1])
    }
    await history.seek(history.lastStep)
    expect(p.inspect()).toEqual(states.at(-1))
    expect(p.retain).toHaveBeenCalledOnce()
    expect(p.release).not.toHaveBeenCalled()
    adapter.reset()
    expect(p.release).toHaveBeenCalledOnce()
    expect(history.lastStep).toBe(0)
  })

  it('replays calls inside scalar and aggregate new initializers', async ({ onTestFinished }) => {
    const p = program(`struct Pair { int left; int right; };
int take(int *n) {
  *n = *n + 1;
  cout << *n << ' ';
  return *n;
}
int main() {
  int n = 5;
  int *a = new int(/* first */ take(&n));
  Pair *b = new Pair{*a, /* second */ take(&n)};
  cout << b->left << ' ' << b->right << ' ' << n;
  delete b;
  delete a;
}`)
    onTestFinished(p.dispose)
    const { adapter, history } = p
    const states = [p.inspect()]
    while (!adapter.state.halted && states.length < 24) {
      adapter.step()
      states.push(p.inspect())
    }
    expect(adapter.state.error).toBeNull()
    expect(adapter.state.stdout).toBe('6 7 6 7 7')
    expect(states.some(s => s.state.stdout === '6 ' && s.roots.some(root => root[1] === 'caller'))).toBe(true)
    for (let i = states.length - 2; i >= 0; i--) {
      await history.seek(i)
      expect(p.inspect()).toEqual(states[i])
      adapter.step()
      expect(p.inspect()).toEqual(states[i + 1])
    }
  })

  it.for(['[2]', '[]'])('replays the lifetime of an element returned through array parameter items%s', async (bound, { onTestFinished }) => {
    const p = program(`struct Item { int count; };
Item *next(Item items${bound}) {
  items[1].count++;
  return items + 1;
}
int main() {
  Item *alias = nullptr;
  {
    Item data[2];
    data[1].count = 4;
    alias = next(data);
    alias->count += 3;
    cout << data[1].count << ' ' << alias->count;
  }
  cout << alias->count;
}`)
    onTestFinished(p.dispose)
    const { adapter, history } = p
    const states = [p.inspect()]
    while (!adapter.state.halted && states.length < 24) {
      adapter.step()
      states.push(p.inspect())
    }
    expect(adapter.state.stdout).toBe('8 8')
    expect(adapter.state.error?.message).toContain('Use after free')
    for (let i = states.length - 2; i >= 0; i--) {
      await history.seek(i)
      expect(p.inspect()).toEqual(states[i])
      adapter.step()
      expect(p.inspect()).toEqual(states[i + 1])
    }
  })

  it('checks array parameter arity before evaluating arguments', ({ onTestFinished }) => {
    const p = program(`int first(int items[]) { return items[0]; }
int main() { int a[2]; int i = 0; cout << first(a, i++); }`)
    onTestFinished(p.dispose)
    const { adapter } = p
    adapter.step()
    adapter.step()
    const before = p.inspect()
    adapter.step()
    expect(adapter.state.error?.message).toBe('first expects 1 argument, got 2')
    expect(p.inspect().bytes).toEqual(before.bytes)
    expect(p.inspect().allocations).toEqual(before.allocations)
  })

  it('replays calls with empty void parameter lists and comments in printf', async ({ onTestFinished }) => {
    const p = program(`int answer(/* none */ void) { return 7; }
int main(void) { printf(/* format */ "%d", /* value */ answer()); }`)
    onTestFinished(p.dispose)
    const { adapter, history } = p
    const initial = p.inspect()
    while (!adapter.state.halted && history.position < 10)
      adapter.step()
    expect(adapter.state.error).toBeNull()
    expect(adapter.state.stdout).toBe('7')
    const done = p.inspect()
    await history.seek(0)
    expect(p.inspect()).toEqual(initial)
    await history.seek(history.lastStep)
    expect(p.inspect()).toEqual(done)
  })

  it.for([
    { parameter: 'int', argument: '8' },
    { parameter: 'int *', argument: 'nullptr' },
  ])('locates an unsupported unnamed $parameter at setup', ({ parameter, argument }, { onTestFinished }) => {
    const prefix = 'int first(int x, /* ignored */ '
    const p = program(`${prefix}${parameter} /* unused */) { return x; }
int main() { cout << first(7, ${argument}); }`)
    onTestFinished(p.dispose)
    const column = prefix.length + 1
    const at = { line: 1, column, length: parameter.length }
    expect(p.adapter.state.error).toMatchObject({ message: 'Unsupported: unnamed parameter', at })
    expect(p.source.errorRange(at)).toEqual({ startLine: 1, startColumn: column, endLine: 1, endColumn: column + parameter.length })
    expect(p.adapter.step().done).toBe(true)
    expect(p.history.position).toBe(0)
  })

  it.for([
    { call: 'scanf("%d", &a[i++])', target: 'scanf', message: 'Function scanf not found' },
    { call: 'std::scanf("%d", &a[i++])', target: 'std::scanf', message: 'Unsupported: call to std::scanf' },
    { call: 'take(misspelled(i++))', target: 'misspelled', message: 'Function misspelled not found' },
    { call: 'new int{misspelled(i++)}', target: 'misspelled', message: 'Function misspelled not found' },
    { call: 'take(i++, 1)', target: '(i++, 1)', message: 'take expects 1 argument, got 2' },
    { call: 'take(*&missing)', target: 'missing', message: 'Variable missing not found' },
  ])('replays the error at $target without executing a failed call', async ({ call, target, message }, { onTestFinished }) => {
    const line = `  cout << i << ${call};`
    const p = program(`int take(int n) { return n; }
int main() {
  int a[1];
  int i = 0;
${line}
}`)
    onTestFinished(p.dispose)
    const { adapter, history } = p
    adapter.step()
    adapter.step()
    const before = p.inspect()
    const column = line.indexOf(target) + 1
    const at = { line: 5, column, length: target.length }
    expect(adapter.step().done).toBe(true)
    expect(adapter.state.error).toMatchObject({ message, at })
    expect(adapter.state.stdout).toBe('0')
    expect(adapter.lastStep.value.writes).toEqual([])
    expect(p.source.errorRange(at)).toEqual({ startLine: 5, startColumn: column, endLine: 5, endColumn: column + target.length })
    const failed = p.inspect()
    await history.seek(2)
    expect(p.inspect()).toEqual(before)
    adapter.step()
    expect(p.inspect()).toEqual(failed)
  })

  it('rewinds a null dereference, restores symbols and can repeat the failure', async ({ onTestFinished }) => {
    const p = program('int main() { int x = 7; int *ptr = nullptr; *ptr = x; }')
    onTestFinished(p.dispose)
    const { adapter, history } = p
    adapter.step()
    adapter.step()
    const before = p.inspect()
    const address = adapter.symbols!.addrOf('x')!
    expect(adapter.step().done).toBe(true)
    expect(adapter.state.error?.message).toMatch(/null/i)
    const failed = p.inspect()
    await history.seek(2)
    expect(p.inspect()).toEqual(before)
    expect(adapter.symbols!.nameAt(address)?.name).toBe('x')
    adapter.step()
    expect(p.inspect()).toEqual(failed)
  })

  it.for([
    { expression: 'n / zero', message: 'Integer division by zero' },
    { expression: 'n % zero', message: 'Integer remainder by zero' },
    { expression: 'n /= zero', message: 'Integer division by zero' },
    { expression: 'n %= zero', message: 'Integer remainder by zero' },
    { expression: 'n /= 0.0', message: 'Cannot store a non-finite result in an integer' },
  ])('rewinds and replays a failed $expression without storing a result', async ({ expression, message }, { onTestFinished }) => {
    const p = program(`int main() {
  int n = 7, zero = 0;
  cout << n << (${expression}) << 99;
}`)
    onTestFinished(p.dispose)
    const { adapter, history } = p
    adapter.step()
    const before = p.inspect()
    const address = adapter.symbols!.addrOf('n')!
    expect(adapter.step().done).toBe(true)
    const at = { line: 3, column: 17, length: expression.length }
    expect(adapter.state.error).toEqual({ kind: 'runtime', message, at })
    expect(adapter.state.currentLocation).toEqual(at)
    expect(adapter.state.stdout).toBe('7')
    expect(adapter.recentEvents.value.slice(-2)).toMatchObject([
      { kind: 'stdout', text: '7' },
      { kind: 'error', errorKind: 'runtime', message, at },
    ])
    expect(adapter.lastStep.value.writes).toEqual([])
    expect(adapter.lastStep.value.changes).toEqual([])
    expect(adapter.values!.at(address)?.display).toBe('7')
    const failed = p.inspect()
    await history.seek(1)
    expect(p.inspect()).toEqual(before)
    await history.seek(2)
    expect(p.inspect()).toEqual(failed)
  })

  it('keeps the selected byte order through rewind and resume', async ({ onTestFinished }) => {
    const p = program('int main() { int x = 256; x++; x++; }')
    onTestFinished(p.dispose)
    const { adapter, memory, history } = p
    adapter.step()
    const address = adapter.symbols!.addrOf('x')!
    adapter.step()
    memory.setEndianness!('be')
    expect(history.position).toBe(2)
    await history.seek(1)
    expect(memory.currentEndianness).toBe('be')
    expect([0, 1, 2, 3].map(i => memory.readByte(address + i))).toEqual([0, 0, 1, 0])
    adapter.step()
    expect(memory.readByte(address + 3)).toBe(1)
    expect(adapter.lastStep.value.changes).toContainEqual({ kind: 'byte', address: address + 3, length: 1 })
    expect(adapter.values!.at(address)?.display).toBe('257')
  })

  it('honors a byte order change during replay without cancelling the requested step', async ({ onTestFinished }) => {
    const p = program('int main() { int x = 256; x++; x++; }')
    onTestFinished(p.dispose)
    const { adapter, memory, history } = p
    adapter.step()
    adapter.step()
    adapter.step()
    const address = adapter.symbols!.addrOf('x')!
    let time = 0
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => time += 50)
    onTestFinished(() => clock.mockRestore())
    const rewind = history.seek(2)
    expect(rewind).toBeInstanceOf(Promise)
    memory.setEndianness!('be')
    await rewind
    expect(history.position).toBe(2)
    expect(memory.currentEndianness).toBe('be')
    expect(memory.readByte(address + 3)).toBe(1)
    expect(adapter.lastStep.value.changes).toContainEqual({ kind: 'byte', address: address + 3, length: 1 })
  })

  it('exposes one consistent location, byte and value to synchronous observers', async ({ onTestFinished }) => {
    const p = program('int main() { int x = 1; x++; }')
    onTestFinished(p.dispose)
    const { adapter, memory, history } = p
    adapter.step()
    const address = adapter.symbols!.addrOf('x')!
    function read() {
      return [
        history.position,
        adapter.state.currentLocation,
        adapter.values!.at(address)?.display,
        memory.readByte(address),
      ]
    }
    const expected = read()
    adapter.step()
    const updates: ReturnType<typeof read>[] = []
    onTestFinished(watch(read, value => updates.push(value), { flush: 'sync' }))
    await history.seek(1)
    expect(updates).toEqual([expected])
  })

  it('keeps output beyond the event log, publishes only the requested step and cancels on reset', async ({ onTestFinished }) => {
    const p = program('int main() { int x = 0; while (true) { cout << x++ << " "; } }')
    onTestFinished(p.dispose)
    const { adapter, history } = p
    const count = 155
    adapter.step() // Declare x.
    adapter.step() // Enter the loop.
    for (let i = 0; i < count; i++) {
      adapter.step() // Print and increment.
      adapter.step() // Test the next iteration.
    }
    const target = history.position
    const before = p.inspect()
    expect(before.state.stdout).toBe(Array.from({ length: count }, (_, i) => `${i} `).join(''))
    expect(before.events[0].seq).toBeGreaterThan(0)
    adapter.step()
    expect(adapter.state.stdout).toBe(`${before.state.stdout}${count} `)
    const updates = vi.fn()
    const stop = watch(adapter.version, () => updates(history.position, adapter.state.stdout), { flush: 'sync' })
    onTestFinished(stop)
    await history.seek(target)
    expect(updates.mock.calls).toEqual([[target, before.state.stdout]])
    expect(p.inspect()).toEqual(before)
    let time = 0
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => time += 50)
    onTestFinished(() => clock.mockRestore())
    const stale = history.seek(target - 10)
    expect(stale).toBeInstanceOf(Promise)
    expect(p.inspect()).toEqual(before)
    adapter.reset()
    await stale
    expect(history.position).toBe(0)
    expect(adapter.state.stdout).toBe('')
    expect(adapter.values!.roots()).toEqual([])
    expect(p.release).toHaveBeenCalledOnce()
  })
})
