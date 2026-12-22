// Shared test harness for the JS teaching-subset interpreter.
// Parses source with the checked-in tree-sitter-javascript grammar, drives the
// generator to completion, and exposes small readers so the four area specs
// (expressions / statements / functions / programs) stay declarative.
import type { InterpEvent, JsContext, JsInterpreterError, JsValue } from '~/languages/javascript/runtime/types'
import { Language, Parser } from 'web-tree-sitter'
import { createJsInterpreter } from '~/languages/javascript/runtime'

let parserPromise: Promise<Parser> | null = null

/** Memoized JS parser (web-tree-sitter init is async + global). */
export async function getJsParser(): Promise<Parser> {
  if (!parserPromise) {
    parserPromise = (async () => {
      await Parser.init()
      const lang = await Language.load('src/languages/javascript/assets/grammar.wasm')
      const p = new Parser()
      p.setLanguage(lang)
      return p
    })()
  }
  return parserPromise
}

/** Safety cap so a buggy loop fails loudly instead of hanging the suite. */
const MAX_STEPS = 100_000

export interface RunResult {
  context: JsContext
  stdout: string
  /** Thrown interpreter error (unsupported/runtime), captured — never rethrown. */
  error: JsInterpreterError | null
  steps: number
}

/**
 * Parse + run `code` to completion (or first thrown error). Errors are
 * captured into `result.error` (with `.line`) rather than thrown, so error-case
 * specs can assert on them; value specs read `result.context` afterwards.
 */
export function run(parser: Parser, code: string): RunResult {
  const tree = parser.parse(code)!
  const interp = createJsInterpreter()
  let error: JsInterpreterError | null = null
  let steps = 0
  try {
    interp.init(tree)
    while (!interp.context.halted && steps < MAX_STEPS) {
      interp.step()
      steps++
    }
    if (steps >= MAX_STEPS)
      throw new Error(`Step cap (${MAX_STEPS}) exceeded — probable infinite loop`)
  }
  catch (e) {
    error = e as JsInterpreterError
  }
  return { context: interp.context, stdout: interp.context.stdout, error, steps }
}

/** One completed step: its event batch + observable GC / heap state. */
export interface StepSnapshot {
  /** Copy of context.events for THIS step (allocs/writes/refs, then frees). */
  events: InterpEvent[]
  /** Ids freed this step (from the step's `free` events), in emit order. */
  collected: number[]
  /** Ids allocated this step (from the step's `alloc` events), in emit order. */
  allocated: number[]
  /** Live heap ids AFTER this step's sweep, ascending. */
  heapIds: number[]
  /** 1-based line of currentNode after the step, or null. */
  line: number | null
}

export interface StepRunResult {
  context: JsContext
  snapshots: StepSnapshot[]
  error: JsInterpreterError | null
}

/**
 * Drive the interpreter ONE step at a time, snapshotting the per-step event
 * batch, the ids allocated/collected that step, and the surviving heap ids.
 * This is the lens the GC + event-ordering specs read: it exposes exactly what
 * the (next task's) adapter will drain after each `step()`.
 */
export function runSteps(parser: Parser, code: string): StepRunResult {
  const tree = parser.parse(code)!
  const interp = createJsInterpreter()
  const snapshots: StepSnapshot[] = []
  let error: JsInterpreterError | null = null
  try {
    interp.init(tree)
    let steps = 0
    while (!interp.context.halted && steps < MAX_STEPS) {
      interp.step()
      steps++
      const events = [...interp.context.events]
      snapshots.push({
        events,
        collected: events.filter(e => e.kind === 'free').map(e => (e as { id: number }).id),
        allocated: events.filter(e => e.kind === 'alloc').map(e => (e as { id: number }).id),
        heapIds: [...interp.context.heap.objects.keys()].sort((a, b) => a - b),
        line: interp.context.currentNode ? interp.context.currentNode.startPosition.row + 1 : null,
      })
    }
    if (steps >= MAX_STEPS)
      throw new Error(`Step cap (${MAX_STEPS}) exceeded — probable infinite loop`)
  }
  catch (e) {
    error = e as JsInterpreterError
  }
  return { context: interp.context, snapshots, error }
}

/** Read a top-level (global-scope) binding's current value, or undefined. */
export function getVar(ctx: JsContext, name: string): JsValue | undefined {
  return ctx.globals.get(name)?.value
}

/**
 * Deep-materialize a JsValue into a plain JS value for readable assertions:
 * refs become the underlying object/array (recursively), `{ undefined: true }`
 * becomes the string `'undefined'` (distinct from a real `null`/absent), so
 * `toEqual` comparisons read naturally.
 */
export function toPlain(ctx: JsContext, v: JsValue | undefined, seen = new Set<number>()): unknown {
  if (v === undefined)
    return '<none>'
  if (v === null || typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean')
    return v
  if ('undefined' in v)
    return 'undefined'
  // ref
  if (seen.has(v.ref))
    return `#${v.ref}(cycle)`
  seen.add(v.ref)
  const obj = ctx.heap.get(v.ref)
  if (!obj)
    return `#${v.ref}(dead)`
  if (obj.kind === 'array') {
    const len = obj.props.get('length')
    const n = typeof len === 'number' ? len : 0
    const out: unknown[] = []
    for (let i = 0; i < n; i++)
      out.push(toPlain(ctx, obj.props.get(String(i)), seen))
    return out
  }
  const out: Record<string, unknown> = {}
  for (const [k, val] of obj.props)
    out[k] = toPlain(ctx, val, seen)
  return out
}
