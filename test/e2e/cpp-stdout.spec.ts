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

test.beforeEach(async ({ page }) => {
  await page.addInitScript((source) => {
    localStorage.setItem('selected-language', 'cpp')
    localStorage.setItem('draft:cpp', source)
    localStorage.setItem('sim-speed', '50')
  }, code)
  await page.goto('./')
  await expect(page.getByTestId('btn-step')).toHaveAttribute('data-ready', 'true', { timeout: 20_000 })
  await expect(page.getByTestId('terminal-panel')).toHaveCount(0)
})

test('C++ output opens the desktop Terminal and follows Step Back and Step', async ({ page }) => {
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
