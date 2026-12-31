import type { Locator, Page } from '@playwright/test'
import { expect, test } from '@playwright/test'

const code = String.raw`#include <iostream>
#include <cstdio>
int main() {
  int x = 42;
  std::cout << "x = " << x << std::endl;
  printf("%s %c: %.2f%%\n", "Group", 'A', 12.5);
}`
const firstLine = 'x = 42\n'
const fullOutput = `${firstLine}Group A: 12.50%\n`

async function expectArrowAtRow(arrow: Locator, target: Locator) {
  await expect(arrow).toHaveCount(1)
  await expect.poll(async () => {
    const row = (await target.boundingBox())!
    const head = await arrow.evaluate((path: SVGPathElement) =>
      path.getPointAtLength(path.getTotalLength()).matrixTransform(path.getScreenCTM()!).y)
    return Math.abs(head - (row.y + row.height / 2))
  }).toBeLessThan(2)
}

async function openProgram(page: Page, program = code) {
  await page.addInitScript((source) => {
    localStorage.setItem('selected-language', 'cpp')
    localStorage.setItem('draft:cpp', source)
    localStorage.setItem('sim-speed', '50')
  }, program)
  await page.goto('./')
  await expect(page.getByTestId('btn-step')).toHaveAttribute('data-ready', 'true', { timeout: 20_000 })
  await expect(page.getByTestId('terminal-panel')).toHaveCount(0)
}

test('a literal pointer links to its characters and replays the bytes read by printf', async ({ page }) => {
  await openProgram(page, `int main() {
    const char *s = "Hi";
    s++;
    printf("%s", s);
    s = nullptr;
  }`)
  const step = page.getByTestId('btn-step')
  const back = page.getByTestId('btn-step-back')
  const cards = page.locator('[data-testid^="ds-item-"]')
  const literal = cards.filter({ hasText: '"Hi"' })
  const edges = page.getByTestId('ds-view').locator('svg path')
  const pointer = page.getByTestId('stack-column').locator('[data-pointer-source]')

  await step.click()
  await expect(cards).toHaveCount(2)
  await expect(literal).toContainText('\'\\0\' (0)')
  await expect(edges).toHaveCount(2)
  const arrow = page.locator('path[marker-end="url(#arrow-head-primary)"]')
  await pointer.hover()
  await expect(page.locator('.monaco-editor .bg-cyan-500')).toBeVisible()
  const allocationRows = page.getByTestId('stack-column').locator('[data-field-addr]')
  const graphRows = literal.locator('[data-field-addr]')
  await expectArrowAtRow(edges.first(), graphRows.first())
  await expectArrowAtRow(arrow, allocationRows.first())

  await step.click()
  await pointer.hover()
  await expectArrowAtRow(edges.first(), graphRows.nth(1))
  await expectArrowAtRow(arrow, allocationRows.nth(1))

  await step.click()
  await expect(page.getByRole('region', { name: 'Terminal' })).toHaveText('i')
  await expect(cards).toHaveCount(2)
  const read = literal.locator('[data-field-addr][class*="bg-green-"]')
  await expect(read).toHaveCount(2)
  await expect(read.first()).toContainText('\'i\'')
  await expect(read.last()).toContainText('\'\\0\'')

  await step.click()
  await expect(literal).toHaveCount(0)
  await expect(edges).toHaveCount(0)
  await back.click()
  await expect(read).toHaveCount(2)
  await expect(edges).toHaveCount(2)
})

test('marks the dereference and stops linking the pointer when it reaches the array end', async ({ page }) => {
  await openProgram(page, `int main() {
    int a[2];
    int neighbor = 97;
    int *p = &a[1];
    (*p)++;
    p++;
    cout << p[-1] << ' ' << neighbor;
  }`)
  const step = page.getByTestId('btn-step')
  const stack = page.getByTestId('stack-column')
  const pointer = stack.locator('[data-pointer-source]')
  const arrow = page.locator('path[marker-end="url(#arrow-head-primary)"]')
  const updates = page.locator('.monaco-editor .operand-read.operand-write')
  const edges = page.getByTestId('ds-view').locator('svg path')
  for (let i = 0; i < 4; i++) await step.click()
  await expect(updates).toHaveText('*')
  await expect(page.locator('.monaco-editor .operand-read:not(.operand-write)')).toHaveText('p')
  await expect(edges.first()).toBeVisible()
  await pointer.hover()
  await expectArrowAtRow(arrow, stack.locator('[data-field-addr]').nth(1))
  await step.click()
  await expect(updates).toHaveText('p')
  await pointer.hover()
  await expect(arrow).toHaveCount(0)
  await expect(edges).toHaveCount(0)
  await step.click()
  await expect(page.getByRole('region', { name: 'Terminal' })).toHaveText('1 97')
  await page.getByTestId('btn-step-back').click()
  await page.getByTestId('btn-step-back').click()
  await expect(updates).toHaveText('*')
  await expect(edges.first()).toBeVisible()
  await pointer.hover()
  await expectArrowAtRow(arrow, stack.locator('[data-field-addr]').nth(1))
})

test('replays a split UTF-8 character and preserves the integer when a store fails', async ({ page }) => {
  await openProgram(page, String.raw`int main() {
    int n = 7;
    cout << "caf\xc3";
    printf("%c", 0xa9);
    n = n / 0.0;
  }`)
  const output = page.getByRole('region', { name: 'Terminal' })
  const step = page.getByTestId('btn-step')
  const back = page.getByTestId('btn-step-back')
  const error = page.getByRole('alert').filter({ hasText: 'non-finite' })
  const n = page.getByTestId('stack-column').getByText('7', { exact: true })

  await step.click()
  await step.click()
  await expect(output).toHaveText('caf')
  await step.click()
  await expect(output).toHaveText('café')
  await step.click()
  await expect(error).toContainText('line 5')
  await expect(n).toBeVisible()

  await back.click()
  await expect(error).toHaveCount(0)
  await back.click()
  await expect(output).toHaveText('caf')
  await step.click()
  await expect(output).toHaveText('café')
  await step.click()
  await expect(error).toContainText('line 5')
  await expect(n).toBeVisible()
})

test('C++ output opens the desktop Terminal and follows Step Back and Step', async ({ page }) => {
  await openProgram(page)
  const output = page.getByRole('region', { name: 'Terminal' })
  const run = page.getByRole('button', { name: 'Run', exact: true })
  const back = page.getByRole('button', { name: 'Step Back' })
  const step = page.getByRole('button', { name: 'Step', exact: true })
  await run.click()
  await expect(output).toBeVisible()
  await expect(output).toHaveJSProperty('textContent', fullOutput)
  await expect(run).toBeVisible()

  await back.click() // Undo the halt.
  await expect(output).toHaveJSProperty('textContent', fullOutput)
  await back.click()
  await expect(output).toHaveJSProperty('textContent', firstLine)
  await back.click()
  await expect(output).toHaveCount(0)
  await step.click()
  await expect(output).toHaveJSProperty('textContent', firstLine)
  await step.click()
  await expect(output).toHaveJSProperty('textContent', fullOutput)
})

test.describe('C++ on mobile', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } })

  test('shows the complete output below the active program view', async ({ page }) => {
    await openProgram(page)
    const output = page.getByRole('region', { name: 'Terminal' })
    await page.getByRole('button', { name: 'Run', exact: true }).tap()
    await expect(output).toHaveJSProperty('textContent', fullOutput)
    await expect(page.getByTestId('terminal-panel')).toBeInViewport({ ratio: 1 })
    expect(await output.evaluate(el => el.scrollWidth === el.clientWidth && el.scrollHeight === el.clientHeight)).toBe(true)

    await page.getByRole('tab', { name: 'Visualize' }).tap()
    await expect(page.getByRole('tabpanel', { name: 'Visualize' })).toBeInViewport({ ratio: 1 })
    await expect(output).toBeInViewport({ ratio: 1 })
    await expect(output).toHaveJSProperty('textContent', fullOutput)
  })
})
