import { expect, test } from '@playwright/test'

for (const [language, label, asset, incomplete] of [
  ['cpp', 'parser runtime', /\/web-tree-sitter[^/]*\.wasm(?:\?.*)?$/],
  ['mips', 'MIPS loader', /\/jsspim\/wasm\.js$/],
  ['mips', 'MIPS runtime', /\/jsspim\/wasm\.wasm$/],
  ['mips', 'MIPS data', /\/jsspim\/wasm\.data$/],
  ['mips', 'incomplete MIPS loader', /\/jsspim\/wasm\.js$/, true],
  ['mips', 'incomplete MIPS runtime', /\/jsspim\/wasm\.wasm$/, true],
  ['mips', 'incomplete MIPS data', /\/jsspim\/wasm\.data$/, true],
] as const) {
  test(`switching languages recovers from a failed ${label} download`, async ({ page }) => {
    const errors: Error[] = []
    page.on('pageerror', error => errors.push(error))
    let blocked = 0
    await page.route(asset, (route) => {
      blocked++
      return incomplete
        ? route.fulfill({ body: '/* truncated */', contentType: 'application/javascript' })
        : route.abort()
    })
    const languageSelect = page.getByRole('combobox')
    const step = page.getByTestId('btn-step')
    await page.goto('./')
    if (language === 'mips') {
      await expect(step).toHaveAttribute('data-status', 'ready', { timeout: 20000 })
      await languageSelect.selectOption(language)
    }
    await expect.poll(() => blocked, { timeout: 20000 }).toBeGreaterThan(0)
    await expect(step).toHaveAttribute('data-status', 'error')
    await page.unroute(asset)
    await languageSelect.selectOption(language === 'mips' ? 'javascript' : 'mips')
    await expect(step).toHaveAttribute('data-status', 'ready', { timeout: 20000 })
    await languageSelect.selectOption(language)
    await expect(step).toHaveAttribute('data-status', 'ready', { timeout: 20000 })
    await step.click()
    await expect(step).toHaveAttribute('data-step', '1')
    expect(errors).toEqual([])
  })
}
