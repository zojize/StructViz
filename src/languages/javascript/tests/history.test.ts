import type { AdapterHandle } from '~/language-support/contract/adapter'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { nextTick, shallowRef, watch } from 'vue'
import { EVENT_LOG_LIMIT } from '~/language-support/contract/adapter'
import { useJsAdapter } from '../adapter'
import { templates } from '../templates'
import { getJsParser } from './runtime/harness'

let parser: Awaited<ReturnType<typeof getJsParser>>
beforeAll(async () => {
  parser = await getJsParser()
})

function program(text: string) {
  const code = shallowRef(text)
  const tree = parser.parse(text)!
  const release = vi.fn()
  const retain = vi.fn(() => release)
  const adapter = useJsAdapter(code, tree, retain)
  adapter.init()
  return {
    adapter,
    history: adapter.history!,
    code,
    retain,
    release,
    dispose() {
      adapter.dispose()
      tree.delete()
    },
  }
}

// Project references as keys so cycles and shared objects stay distinguishable.
function inspect(adapter: AdapterHandle) {
  const values = adapter.values!
  const stack = values.scopeStack!()
  return {
    state: { ...adapter.state },
    source: adapter.source!.current(),
    statement: adapter.source!.statement(),
    effects: adapter.lastStep.value,
    active: [stack.activeFrameKey, stack.activeScopeKey],
    frames: stack.frames.map(frame => [frame.key, frame.scopes.map(scope => scope.key)]),
    scopes: values.scopes!().map(scope => [scope.key, scope.bindings.map(node => node.loc.key), scope.returnValue?.display]),
    roots: values.roots().map(root => [root.loc.key, root.display, root.children().map(field => [field.loc.key, field.display])]),
    edges: values.pointers().map(edge => [edge.from.loc.key, edge.to.key]),
    events: adapter.recentEvents.value,
  }
}

describe('execution history', () => {
  it.for(['scope-layers', 'gc-demo', 'scope-and-objects'])('restores and resumes every step of %s', async (name, { onTestFinished }) => {
    const p = program(templates.sources[name])
    onTestFinished(p.dispose)
    const { adapter, history } = p
    expect(history.position).toBe(0)
    const states = [inspect(adapter)]
    while (!adapter.state.halted && states.length < 200) {
      adapter.step()
      expect(history.position).toBe(states.length)
      states.push(inspect(adapter))
    }
    expect(adapter.state.halted).toBe(true)
    expect(adapter.state.error).toBeNull()
    for (let target = states.length - 2; target >= 0; target--) {
      const version = adapter.version.value
      await history.seek(target)
      expect(history.position).toBe(target)
      expect(adapter.version.value).toBe(version + 1)
      expect(inspect(adapter)).toEqual(states[target])
      adapter.step()
      expect(inspect(adapter)).toEqual(states[target + 1])
    }
    expect(p.retain).toHaveBeenCalledOnce()
    expect(p.release).not.toHaveBeenCalled()
  })

  it.for([
    {
      name: 'a computed array length store that returns negative zero',
      code: `
        const values = [3, 7];
        const field = [0];
        function clear() { field[0] = "length"; return -0; }
        const result = values[field] = clear();
        console.log(1 / result, 1 / values.length, values[0]);
      `,
      stdout: '-Infinity Infinity undefined\n',
    },
    {
      name: 'array updates and a right operand that changes the left operand',
      code: `
        const digits = [2];
        function change() { digits[0] = 4; return 3; }
        let x = digits;
        x += change();
        let y = [7];
        console.log(x, y++, y, digits[0]);
      `,
      stdout: '43 7 8 4\n',
    },
    {
      name: 'a commented branch and grouped update',
      code: 'let xs = [1_000]; let i = 0; if (false) i++; else /* fallback */ (xs[i++]) += 2; console.log("\\u{1F331}", xs[0], i);',
      stdout: '🌱 1002 1\n',
    },
    {
      name: 'a call below a conditional return on both branches',
      code: `
        const xs = [10, 20, 30];
        function take() { return xs.pop(); }
        function choose(stop) {
          if (stop) return
            (take());
          return xs.length;
        }
        console.log(choose(true), xs.length, choose(false), xs.length);
      `,
      stdout: 'undefined 3 2 2\n',
    },
    {
      name: 'a nested helper calling the global list counter',
      code: `
        function count(node) {
          function countRest(next) {
            if (next === null) return 0;
            return count(next);
          }
          return 1 + countRest(node.next);
        }
        const tail = { next: null };
        console.log(count({ next: tail }), count(tail));
      `,
      stdout: '2 1\n',
    },
    {
      name: 'parameters shadowing undefined across repeated calls',
      code: `
        class Box { constructor(undefined) { this.value = undefined; } }
        function next(undefined) { return new Box(++undefined); }
        console.log(next(3).value, next(6).value, undefined, { undefined }.undefined);
      `,
      stdout: '4 7 undefined undefined\n',
    },
    {
      name: 'an array call whose argument shadows the method and replaces the binding',
      code: `
        let a = [7];
        const original = a;
        function replace() { a.push = 0; a = [9]; return original; }
        a.push({ n: 1 }, replace());
        console.log(original[1].n, original[2] === original, a.length, a[0]);
      `,
      stdout: '1 true 1 9\n',
    },
  ])('replays $name with the same field accesses', async ({ code, stdout }, { onTestFinished }) => {
    const p = program(code)
    onTestFinished(p.dispose)
    const { adapter, history } = p
    const states = [inspect(adapter)]
    while (!adapter.state.halted && history.position < 20) {
      adapter.step()
      states.push(inspect(adapter))
    }
    expect(adapter.state.error).toBeNull()
    expect(adapter.state.stdout).toBe(stdout)
    for (let step = states.length - 2; step >= 0; step--) {
      await history.seek(step)
      expect(inspect(adapter)).toEqual(states[step])
      adapter.step()
      expect(inspect(adapter)).toEqual(states[step + 1])
    }
  })

  it.for([
    ['const Node = stack[0]; new Node(take());', 'Node is not a constructor'],
    ['const Node = stack[0]; new (Node)(take());', 'Node is not a constructor'],
    ['function Node() {} new Node(take(), missing);', 'missing is not defined'],
    ['const obj = {}; (obj.push)(take());', 'obj.push is not a function'],
    ['stack.push = 0; (stack["push"])(take(), missing);', 'missing is not defined'],
  ])('replays a popped object and its output across %s', async ([call, error], { onTestFinished }) => {
    const p = program(`
      class Node {}
      const stack = [{ value: 5 }, { value: 8 }];
      function take() {
        const item = stack.pop();
        console.log("removed", item.value);
        return item;
      }
      { ${call} }
    `)
    onTestFinished(p.dispose)
    const { adapter, history } = p
    const states = [inspect(adapter)]
    while (!adapter.state.halted && history.position < 12) {
      adapter.step()
      states.push(inspect(adapter))
    }
    expect(adapter.state.halted).toBe(true)
    expect(adapter.state.error?.message).toContain(error)
    expect(adapter.state.stdout).toBe('removed 8\n')
    expect(adapter.values!.at({ key: '#1[0]', address: null })?.display).toBe('#2')
    expect(adapter.values!.at({ key: '#1[1]', address: null })).toBeNull()
    for (let step = states.length - 2; step >= 0; step--) {
      await history.seek(step)
      expect(inspect(adapter)).toEqual(states[step])
      adapter.step()
      expect(inspect(adapter)).toEqual(states[step + 1])
    }
  })

  it('undoes partial effects on failure and can revisit the failing step', async ({ onTestFinished }) => {
    const p = program('let n = 1; console.log(n); console.log(n++, missing);')
    onTestFinished(p.dispose)
    const { adapter, history } = p
    adapter.step()
    adapter.step()
    const before = inspect(adapter)
    adapter.step()
    const failed = inspect(adapter)
    expect(failed.state.error?.message).toContain('missing')
    expect(history.position).toBe(3)
    expect(adapter.values!.roots()[0].display).toBe('2')
    await history.seek(2)
    expect(inspect(adapter)).toEqual(before)
    expect(adapter.state.stdout).toBe('1\n')
    await history.seek(1)
    expect(adapter.state.stdout).toBe('')
    await history.seek(3)
    expect(inspect(adapter)).toEqual(failed)
  })

  it('publishes only the destination, including events beyond a full log and a large final write', async ({ onTestFinished }) => {
    const args = Array.from({ length: 400 }, (_, i) => i).join(',')
    const p = program(`let i = 0; while (i < 180) { i++; } const a = []; a.push(${args}); console.log(i);`)
    onTestFinished(p.dispose)
    const { adapter, history } = p
    while (!adapter.state.halted && history.position < 1000 && !adapter.state.stdout) adapter.step()
    const end = history.position
    expect(end).toBeGreaterThan(EVENT_LOG_LIMIT)
    const printed = inspect(adapter)
    const changes = vi.fn()
    const stop = watch(adapter.version, () => changes(history.position, adapter.state.stdout), { flush: 'sync' })
    onTestFinished(stop)
    await history.seek(end - 1)
    expect(changes.mock.calls).toEqual([[end - 1, '']])
    expect(adapter.lastStep.value.writes).toHaveLength(400)
    expect(adapter.recentEvents.value).toHaveLength(EVENT_LOG_LIMIT)
    await history.seek(1)
    expect(adapter.values!.roots()[0].display).toBe('0')
    await history.seek(end)
    expect(inspect(adapter)).toEqual(printed)
  })

  it('bounds seeks to visited positions and drops history on restart, edit and reset', async ({ onTestFinished }) => {
    const p = program('let n = 1; n++;')
    onTestFinished(p.dispose)
    const { adapter, history } = p
    adapter.step()
    const version = adapter.version.value
    for (const invalid of [-1, 0.5, Number.NaN, Infinity, 1, 2]) await history.seek(invalid)
    expect(adapter.version.value).toBe(version)
    adapter.init()
    expect(history.lastStep).toBe(0)
    adapter.step()
    adapter.reset()
    expect(history.lastStep).toBe(0)
    adapter.init()
    adapter.step()
    p.code.value = 'let n = 2;'
    await history.seek(0)
    await nextTick()
    expect(history.position).toBe(0)
    expect(history.lastStep).toBe(0)
    expect(adapter.state.halted).toBe(true)
    expect(adapter.recentEvents.value).toEqual([])
    expect(p.release).toHaveBeenCalledTimes(3)
  })

  it('keeps the previous state readable during a slow replay and discards cancelled work', async ({ onTestFinished }) => {
    const p = program('let i = 0; i++; i++; console.log(i);')
    onTestFinished(p.dispose)
    const { adapter, history } = p
    for (let i = 0; i < 4; i++) adapter.step()
    const before = inspect(adapter)
    let time = 0
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => time += 50)
    onTestFinished(() => clock.mockRestore())
    const controller = new AbortController()
    const cancelled = history.seek(3, controller.signal)
    expect(cancelled).toBeInstanceOf(Promise)
    expect(inspect(adapter)).toEqual(before)
    controller.abort()
    await cancelled
    expect(inspect(adapter)).toEqual(before)
    const complete = history.seek(3)
    expect(history.position).toBe(4)
    await complete
    expect(history.position).toBe(3)
    expect(adapter.state.stdout).toBe('')
    const stale = history.seek(2)
    p.code.value = 'const replacement = 10;'
    await nextTick()
    await stale
    expect(history.lastStep).toBe(0)
    expect(adapter.values!.roots()).toEqual([])
    expect(p.release).toHaveBeenCalledOnce()
  })
})
