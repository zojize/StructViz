import type { Page } from '@playwright/test'
import { expect, test } from '@playwright/test'

async function openStore(page: Page, code?: string) {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.addInitScript((source) => {
    localStorage.setItem('selected-language', 'javascript')
    localStorage.setItem('scope-view', 'inspector')
    localStorage.setItem('selected-js-template', 'scope-and-objects')
    localStorage.setItem('sim-speed', '50')
    if (source)
      localStorage.setItem('code', source)
    else
      localStorage.removeItem('code')
  }, code)
  await page.goto('/')
  await expect(page.getByTestId('btn-step')).toHaveAttribute('data-ready', 'true')
}
async function stepUntil(page: Page, test: () => Promise<boolean>) {
  for (let i = 0; i < 120 && !await test(); i++)
    await page.getByTestId('btn-step').click()
  expect(await test()).toBe(true)
}

// Exercise the real interpreter and Monaco editor, not a scripted prototype.
test('scope references trace, rebind, retain dragged positions, and clear on return', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await openStore(page)
  const alias = page.getByTestId('binding-f3:alias')
  await stepUntil(page, () => alias.isVisible())
  await alias.hover()
  await expect(page.locator('[data-testid=store-reference-overlay] > path')).toBeVisible()
  await expect(page.locator('.monaco-editor .bg-cyan-500')).toHaveCount(4)
  await expect(page.getByTestId('object-card-#3')).toHaveClass(/ring-orange/)
  await alias.click()
  await page.mouse.move(600, 60)
  const status = page.getByTestId('scope-object-view').getByRole('status')
  await expect(status).toContainText('alias → #3')
  await stepUntil(page, async () => (await alias.textContent())?.includes('#2') ?? false)
  await expect(status).toContainText('alias → #2')
  await expect(page.getByTestId('object-card-#2')).toHaveClass(/ring-orange/)
  await expect(page.getByTestId('ds-item-#1')).toHaveClass(/border-amber/)
  await expect(page.getByTestId('ds-item-#3')).toContainText('Node {')
  // 5 binding references + 3 object references, each with a visible and hit path.
  await expect(page.getByTestId('ds-view').locator('svg path')).toHaveCount(16)

  const card = page.getByTestId('ds-item-#3')
  const box = (await card.boundingBox())!
  const original = await card.evaluate(el => el.style.transform)
  await page.mouse.move(box.x + 15, box.y + 12)
  await page.mouse.down()
  await page.mouse.move(box.x - 75, box.y + 52, { steps: 10 })
  await page.mouse.up()
  const dropped = await card.evaluate(el => el.style.transform)
  expect(dropped).not.toBe(original)
  await page.getByTestId('btn-step').click()
  expect(await card.evaluate(el => el.style.transform)).toBe(dropped)
  await stepUntil(page, async () => !await alias.isVisible())
  await page.mouse.move(600, 60)
  await expect(page.getByRole('button', { name: 'Clear pin ×' })).toHaveCount(0)
  await expect(page.locator('[data-testid=store-reference-overlay] > path')).toHaveCount(0)
  await page.getByTestId('btn-reset').click()
  await expect(page.locator('[data-testid^="object-card-"]')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('null and collection remove arrows without conflating equal-valued objects', async ({ page }) => {
  await openStore(page, 'let first = {value: 1};\nlet alias = first;\nalias = {value: 1};\nfirst = null;')
  const alias = page.getByTestId('binding-f0:alias')
  await stepUntil(page, () => alias.isVisible())
  await alias.click()
  await page.mouse.move(600, 60)
  await expect(page.getByTestId('object-card-#1')).toHaveClass(/ring-orange/)
  await page.getByTestId('btn-step').click()
  await expect(page.getByTestId('object-card-#2')).toHaveClass(/ring-orange/)
  await expect(page.locator('[data-testid^="object-card-"]')).toHaveCount(2)
  await page.getByTestId('btn-step').click()
  await expect(page.getByTestId('object-card-#1')).toHaveCount(0)
  await page.getByTestId('binding-f0:first').hover()
  await expect(page.locator('[data-testid=store-reference-overlay] > path')).toHaveCount(0)
  await expect(page.getByTestId('scope-object-view').getByRole('status')).toContainText('first = null')
})

test('responsive layout keeps one inspector and preserves the editor', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await openStore(page)
  await stepUntil(page, () => page.getByTestId('binding-f0:meta').isVisible())
  await page.setViewportSize({ width: 600, height: 900 })
  await page.getByRole('button', { name: 'Visualize', exact: true }).click()
  await expect(page.getByTestId('scope-object-view')).toHaveCount(1)
  await expect(page.getByTestId('scope-object-view')).toBeVisible()
  await page.getByTestId('binding-f0:meta').hover()
  await expect(page.locator('[data-testid=store-reference-overlay] > path')).toBeVisible()
  await page.getByRole('button', { name: 'Code', exact: true }).click()
  await expect(page.locator('.monaco-editor')).toBeVisible()
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(page.locator('.monaco-editor')).toBeVisible()
  await expect(page.getByTestId('scope-object-view')).toHaveCount(1)
  expect(errors).toEqual([])
})

test('self-referencing array fields keep a visible loop and can be pinned from the graph', async ({ page }) => {
  await openStore(page, 'const list = []; list.push(list);')
  const field = page.getByTestId('ds-item-#1').locator('[data-field-addr="#1[0]"]')
  await stepUntil(page, () => field.isVisible())
  await field.locator('span').last().click()
  await page.mouse.move(600, 60)
  await expect(page.getByTestId('scope-object-view').getByRole('status')).toContainText('→ #1')
  await expect(page.getByRole('button', { name: 'Clear pin ×' })).toBeVisible()
  await expect(page.locator('[data-testid=store-reference-overlay] > path')).toBeVisible()
  const loopPath = page.getByTestId('ds-view').locator('[data-reference-source="#1[0]"] path[stroke]:not([stroke="transparent"])')
  await expect(loopPath).toBeVisible()
  const loop = (await loopPath.getAttribute('d'))!.match(/-?\d+(?:\.\d+)?/g)!.map(Number)
  expect(loop[0]).toBe(loop[6])
  expect(loop[2]).toBeGreaterThan(loop[0])
  expect(loop[7]).not.toBe(loop[1])
})
