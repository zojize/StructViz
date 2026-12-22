import type { Page } from '@playwright/test'
import { readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'

// One integration test per template, across all supported languages. Each
// runs the template to completion (at fastest simulation speed) and
// compares a structured view-state snapshot against the checked-in golden.
// On first run / after intentional changes, regenerate with:
//
//   bun run test:e2e -- --update-snapshots
//
// The snapshot captures "what the visualization should show" — for C++ that's
// allocations + their byte contents + the pointer graph; for MIPS (JsSpim)
// that's the final register file + non-zero .data bytes + halted/PC/stdout.
// Both shapes are language-specific but stable across font/zoom/animation drift.

const thisDir = dirname(fileURLToPath(import.meta.url))
const cppTemplatesDir = join(thisDir, '..', '..', 'src', 'languages', 'cpp', 'templates')
const mipsTemplatesDir = join(thisDir, '..', '..', 'src', 'languages', 'mips', 'templates')
const jsTemplatesDir = join(thisDir, '..', '..', 'src', 'languages', 'javascript', 'templates')

const cppTemplates = readdirSync(cppTemplatesDir)
  .filter(f => f.endsWith('.cpp'))
  .map(f => f.replace(/\.cpp$/, ''))
  // blank has no breakpoint + no allocations; nothing interesting to snapshot
  .filter(name => name !== 'blank')
  .sort()

const mipsTemplates = readdirSync(mipsTemplatesDir)
  .filter(f => f.endsWith('.s'))
  .map(f => f.replace(/\.s$/, ''))
  .sort()

const jsTemplates = readdirSync(jsTemplatesDir)
  .filter(f => f.endsWith('.js'))
  .map(f => f.replace(/\.js$/, ''))
  // blank has no allocations / output; nothing interesting to snapshot
  .filter(name => name !== 'blank')
  .sort()

interface CppSnapshot {
  endianness: 'le' | 'be'
  pausedAt: { line: number, text: string } | null
  allocations: Array<{ base: string, size: number, region: string, layout: string }>
  liveBytes: Record<string, string>
  pointerEdges: Array<{ source: string, target: string }>
}

interface MipsSnapshot {
  halted: boolean
  pc: string
  pausedAtLine: number | null
  stdout: string
  registers: Record<string, string>
  data: Record<string, string>
}

// The object-graph producer's snapshot: roots + pointer edges keyed on the JS
// producer's synthetic Loc keys (`#id`, `f<frame>:<name>`), plus the live heap
// object count (drops when the GC demo collects its orphaned cycle).
interface JsSnapshot {
  halted: boolean
  pausedAtLine: number | null
  stdout: string
  roots: Array<{ key: string, label: string, kind: string, display: string }>
  edges: Array<{ from: string, to: string }>
  heapCount: number
}

/**
 * Click Run, wait for the play loop to settle (was-running → not-running),
 * then return the language-specific viz snapshot. The was-running latch
 * prevents false-positives on the pre-click idle state.
 */
async function runAndSnapshot<T>(page: Page, vizKey: '__viz' | '__mipsViz' | '__jsViz'): Promise<T> {
  await page.evaluate(() => {
    const w = window as unknown as { __sawRunning: boolean }
    w.__sawRunning = false
  })
  await page.click('[data-testid="btn-run"]')
  await page.waitForFunction((key) => {
    const w = window as unknown as Record<string, { isRunning: () => boolean } | undefined> & { __sawRunning: boolean }
    const viz = w[key]
    if (!viz)
      return false
    if (viz.isRunning()) {
      w.__sawRunning = true
      return false
    }
    return w.__sawRunning === true
  }, vizKey, { timeout: 45_000 })
  const snapshot = () => page.evaluate((key) => {
    const w = window as unknown as Record<string, { snapshot: () => unknown } | undefined>
    return w[key]!.snapshot()
  }, vizKey)
  const final = await snapshot()
  const step = page.getByTestId('btn-step')
  const position = Number(await step.getAttribute('data-step'))
  await page.getByTestId('btn-step-back').click()
  await expect(step).toHaveAttribute('data-step', String(position - 1))
  await step.click()
  await expect(step).toHaveAttribute('data-step', String(position))
  expect(await snapshot()).toEqual(final)
  return final as T
}

test.describe.configure({ mode: 'parallel' })

for (const template of cppTemplates) {
  test(`cpp/${template}: views match golden snapshot`, async ({ page }) => {
    // Pre-seed localStorage so the app boots straight into this template at
    // fastest speed. useStorage treats strings as raw — no JSON.stringify.
    // Also wipe `code` so the default (template source) kicks in instead of
    // whatever previous session happened to leave there.
    await page.addInitScript(({ name }) => {
      localStorage.setItem('selected-language', 'cpp')
      localStorage.setItem('selected-template', name)
      localStorage.setItem('sim-speed', '50')
      localStorage.removeItem('code')
    }, { name: template })
    await page.goto('/')
    // tree-sitter WASM loads asynchronously; btn-step flips data-ready=true
    // once the parser is live. Without this the Run click is a no-op.
    await expect(page.getByTestId('btn-step')).toHaveAttribute('data-ready', 'true', { timeout: 20_000 })

    const snapshot = await runAndSnapshot<CppSnapshot>(page, '__viz')
    const canonical = `${JSON.stringify(snapshot, null, 2)}\n`
    expect(canonical).toMatchSnapshot(`${template}.json`)
  })
}

for (const template of mipsTemplates) {
  test(`mips/${template}: views match golden snapshot`, async ({ page }) => {
    await page.addInitScript(({ name }) => {
      localStorage.setItem('selected-language', 'mips')
      localStorage.setItem('selected-mips-template', name)
      localStorage.setItem('sim-speed', '50')
      localStorage.removeItem('code')
    }, { name: template })
    await page.goto('/')
    // No tree-sitter for MIPS; wait for the register panel to confirm the
    // page mounted MIPS-mode UI before clicking Run.
    await expect(page.locator('.register-panel')).toBeVisible({ timeout: 20_000 })

    const snapshot = await runAndSnapshot<MipsSnapshot>(page, '__mipsViz')
    const canonical = `${JSON.stringify(snapshot, null, 2)}\n`
    // Prefixed (unlike the cpp loop below) because cpp and MIPS template
    // names can collide — the array-sum twin is deliberately named the same
    // in both directories — and the snapshot path template keys purely off
    // this string, with no language/test-title component to disambiguate.
    expect(canonical).toMatchSnapshot(`mips-${template}.json`)
  })
}

for (const template of jsTemplates) {
  test(`javascript/${template}: views match golden snapshot`, async ({ page }) => {
    await page.addInitScript(({ name }) => {
      localStorage.setItem('selected-language', 'javascript')
      localStorage.setItem('selected-js-template', name)
      localStorage.setItem('sim-speed', '50')
      localStorage.removeItem('code')
    }, { name: template })
    await page.goto('/')
    // JS shares the cpp readiness signal: btn-step flips data-ready=true once
    // the tree-sitter-javascript grammar is live and the source parses.
    await expect(page.getByTestId('btn-step')).toHaveAttribute('data-ready', 'true', { timeout: 20_000 })

    const snapshot = await runAndSnapshot<JsSnapshot>(page, '__jsViz')
    const canonical = `${JSON.stringify(snapshot, null, 2)}\n`
    // Prefixed like the MIPS loop: JS template names could collide with cpp/MIPS
    // ones, and the snapshot path keys purely off this string.
    expect(canonical).toMatchSnapshot(`js-${template}.json`)
  })
}
