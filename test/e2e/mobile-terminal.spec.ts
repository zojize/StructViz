import type { Page } from '@playwright/test'
import { expect, test } from '@playwright/test'

test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } })

async function openProgram(page: Page, language: string, code: string) {
  await page.addInitScript(({ language, code }) => {
    localStorage.setItem('selected-language', language)
    localStorage.setItem(`draft:${language}`, code)
    localStorage.setItem('sim-speed', '50')
  }, { language, code })
  await page.goto('./')
  await expect(page.getByTestId('btn-step')).toHaveAttribute('data-ready', 'true', { timeout: 20_000 })
}

test('JavaScript output stays visible across tabs and closing it restores the editor', async ({ page }) => {
  await openProgram(page, 'javascript', 'console.log("Ready");')
  const tabs = page.getByRole('tablist', { name: 'Program view' })
  const code = tabs.getByRole('tab', { name: 'Code' })
  const visualize = tabs.getByRole('tab', { name: 'Visualize' })
  const editor = page.getByRole('tabpanel', { name: 'Code' })
  const terminal = page.getByTestId('terminal-panel')
  await expect(code).toHaveAttribute('aria-selected', 'true')
  await expect(visualize).toHaveAttribute('aria-selected', 'false')
  await expect(terminal).toHaveCount(0)
  const fullHeight = await editor.evaluate(el => el.clientHeight)

  await page.getByRole('button', { name: 'Run', exact: true }).tap()
  await expect(terminal.getByText('Ready', { exact: true })).toBeInViewport({ ratio: 1 })
  await expect(terminal).toBeInViewport({ ratio: 1 })
  expect(await editor.evaluate(el => el.clientHeight)).toBeLessThan(fullHeight)

  await code.press('ArrowRight')
  await expect(visualize).toBeFocused()
  await expect(visualize).toHaveAttribute('aria-selected', 'true')
  await expect(code).toHaveAttribute('aria-selected', 'false')
  await expect(page.getByRole('tabpanel', { name: 'Visualize' })).toBeInViewport({ ratio: 1 })
  await expect(terminal.getByText('Ready')).toBeInViewport({ ratio: 1 })
  const close = terminal.getByRole('button', { name: 'Hide terminal' })
  await expect(close).toHaveAttribute('aria-label', 'Hide terminal')
  await close.tap()
  await expect(terminal).toHaveCount(0)
  await code.tap()
  await expect(editor).toBeVisible()
  expect(await editor.evaluate(el => el.clientHeight)).toBe(fullHeight)
})

test('new output reopens a scrollable terminal beside the editor in landscape', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  const line = '0123456789'.repeat(40)
  await openProgram(page, 'javascript', `console.log("First");\nconsole.log("${line}");`)
  const step = page.getByTestId('btn-step')
  const output = page.getByRole('region', { name: 'Terminal' })
  await step.tap()
  await expect(output).toHaveText('First')
  await page.getByRole('button', { name: 'Hide terminal' }).tap()
  await expect(output).toHaveCount(0)

  await page.setViewportSize({ width: 568, height: 320 })
  await step.tap()
  await expect(output).toContainText(line)
  await expect(output).toBeInViewport({ ratio: 1 })
  const editor = (await page.getByRole('tabpanel', { name: 'Code' }).boundingBox())!
  const terminal = (await page.getByTestId('terminal-panel').boundingBox())!
  expect(editor.x + editor.width).toBeLessThanOrEqual(terminal.x)
  expect(await output.evaluate(el => el.scrollWidth === el.clientWidth)).toBe(true)
  await output.press('End')
  await expect.poll(() => output.evaluate(el => el.scrollTop)).toBeGreaterThan(0)
})

test('MIPS syscall output opens below the active visualization', async ({ page }) => {
  await openProgram(page, 'mips', `.text
.globl main
main:
  li $a0, 731
  li $v0, 1
  syscall
  li $v0, 10
  syscall`)
  await page.getByRole('tab', { name: 'Visualize' }).tap()
  await expect(page.getByRole('tablist', { name: 'Memory view' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Run', exact: true }).tap()
  const terminal = page.getByTestId('terminal-panel')
  await expect(terminal.getByText('731', { exact: true })).toBeInViewport({ ratio: 1 })
  await expect(page.getByTestId('disassembly-view')).toBeInViewport({ ratio: 1 })
  await page.getByRole('button', { name: 'Reset', exact: true }).tap()
  await expect(terminal).toHaveCount(0)
})

test('header, memory, graph and detail controls expose their actions and states', async ({ page }) => {
  await openProgram(page, 'cpp', 'int main() { int value = 42; int *ptr = &value; return 0; }')
  const theme = page.getByRole('button', { name: 'Dark mode' })
  await expect(theme).toHaveAttribute('aria-pressed', 'false')
  await theme.tap()
  await expect(theme).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('link', { name: 'StructViz on GitHub' })).toBeVisible()

  await page.getByRole('tab', { name: 'Visualize' }).tap()
  const step = page.getByTestId('btn-step')
  await step.tap()
  await step.tap()
  const graph = page.getByTestId('ds-view')
  for (const name of ['Zoom out', 'Zoom in', 'Auto-layout'])
    await expect(graph.getByRole('button', { name, exact: true })).toHaveAttribute('aria-label', name)
  await expect(graph.getByRole('button', { name: /^Reset zoom \(\d+%\)$/ })).toBeVisible()

  const memory = page.getByRole('tablist', { name: 'Memory view' })
  const allocations = memory.getByRole('tab', { name: 'Allocations' })
  const bytes = memory.getByRole('tab', { name: 'Bytes' })
  await expect(allocations).toHaveAttribute('aria-selected', 'true')
  await expect(bytes).toHaveAttribute('aria-selected', 'false')
  await allocations.press('End')
  await expect(bytes).toBeFocused()
  await expect(bytes).toHaveAttribute('aria-selected', 'true')
  await expect(allocations).toHaveAttribute('aria-selected', 'false')
  await expect(page.getByRole('tabpanel', { name: 'Bytes' })).toBeVisible()
  const arrows = page.getByRole('button', { name: 'Show all pointer arrows' })
  await expect(arrows).toHaveAttribute('aria-pressed', 'false')
  await arrows.tap()
  await expect(arrows).toHaveAttribute('aria-pressed', 'true')

  await allocations.tap()
  await page.getByTestId('stack-column').getByText('value', { exact: true }).tap()
  const close = page.getByRole('button', { name: 'Close detail' })
  await close.tap()
  await expect(close).toHaveCount(0)
})
