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

test('keyboard resizing reports the live scope divider position', async ({ page }) => {
  await openStore(page, 'const value = 1;')
  const split = page.getByRole('separator', { name: 'Scopes width' })
  await expect(split).toHaveAttribute('aria-valuenow', '43')
  await expect(split).toHaveAttribute('aria-valuemin', '20')
  await expect(split).toHaveAttribute('aria-valuemax', '80')
  const pane = page.getByRole('region', { name: 'Scopes', exact: true })
  const width = (await pane.boundingBox())!.width
  await split.press('ArrowRight')
  await expect.poll(async () => Number(await split.getAttribute('aria-valuenow'))).toBeGreaterThan(43)
  await expect.poll(async () => (await pane.boundingBox())!.width).toBeGreaterThan(width)
  await split.press('ArrowLeft')
  await expect(split).toHaveAttribute('aria-valuenow', '43')
})

test('the inspector, graph and editor distinguish assignments, updates and skipped operands', async ({ page }) => {
  await openStore(page, 'let n = 1; const obj = { count: 2 }; obj.count += n; false && obj.count++; n++;')
  const count = page.locator('[data-field-addr="#1.count"]')
  const binding = page.getByTestId('binding-f0:n')
  await stepUntil(page, async () => await count.count() > 0 && await count.first().getAttribute('data-store-access') === 'read write')
  await expect(count).toHaveCount(2)
  for (const el of await count.all()) {
    await expect(el).toHaveAttribute('data-store-access', 'read write')
    await expect(el).toHaveAccessibleDescription('Read and written')
  }
  await expect(binding).toHaveAttribute('data-store-access', 'read')
  await page.getByTestId('btn-step').click()
  await expect(page.locator('[data-store-access], .monaco-editor .operand-read, .monaco-editor .operand-write')).toHaveCount(0)
  await page.getByTestId('btn-step').click()
  await expect(binding).toHaveAttribute('data-store-access', 'read write')
  await expect(page.locator('.monaco-editor .operand-read.operand-write')).toHaveText('n')
  await page.getByTestId('btn-reset').click()
  await expect(page.locator('[data-store-access], .monaco-editor .operand-read, .monaco-editor .operand-write')).toHaveCount(0)
})

test('array conversion highlights its input fields and restores the failing value on replay', async ({ page }) => {
  await openStore(page, `const size = [3];
const values = [];
values.length = size;
const bad = { toString: 0 };
values.length =
  bad;`)
  const step = page.getByTestId('btn-step')
  const back = page.getByTestId('btn-step-back')
  const cell = page.getByTestId('object-card-#1').locator('[data-field-addr="#1[0]"]')
  const graphCell = page.getByTestId('ds-item-#1').locator('[data-field-addr="#1[0]"]')
  const error = page.locator('.monaco-editor .view-lines .execution-error')
  for (let i = 0; i < 3; i++) await step.click()
  await expect(cell).toHaveAccessibleDescription('Read')
  await expect(graphCell).toHaveClass(/bg-green/)
  await expect(page.locator('.monaco-editor .operand-read')).toHaveText(['values', 'size'])
  await step.click()
  await expect(cell).not.toHaveAttribute('data-store-access')
  await step.click()
  await expect(error).toHaveText('bad')
  await back.click()
  await expect(error).toHaveCount(0)
  await back.click()
  await expect(cell).toHaveAccessibleDescription('Read')
  await expect(graphCell).toHaveClass(/bg-green/)
  await page.getByRole('slider', { name: 'Execution timeline' }).press('End')
  await expect(error).toHaveText('bad')
})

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
  await expect(page.getByTestId('ds-item-f0:first')).toContainText('null')

  const back = page.getByTestId('btn-step-back')
  await back.click()
  await expect(page.getByTestId('object-card-#1')).toBeVisible()
  await expect(page.getByTestId('ds-item-#1')).toBeVisible()
  await expect(page.getByTestId('object-card-#2')).toHaveClass(/ring-orange/)
  await back.click()
  await expect(page.getByTestId('object-card-#2')).toHaveCount(0)
  await expect(page.getByTestId('ds-item-#2')).toHaveCount(0)
  await expect(page.getByTestId('object-card-#1')).toHaveClass(/ring-orange/)
  await expect(page.locator('[data-testid=store-reference-overlay] > path')).toBeVisible()
  await expect(page.getByTestId('scope-object-view').getByRole('status')).toContainText('alias → #1')
  await back.click()
  await expect(alias).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Clear pin ×' })).toHaveCount(0)
})

test('responsive layout keeps one inspector and preserves the editor', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await openStore(page)
  await stepUntil(page, () => page.getByTestId('binding-f0:meta').isVisible())
  await page.setViewportSize({ width: 600, height: 900 })
  await page.getByRole('tab', { name: 'Visualize', exact: true }).click()
  await expect(page.getByTestId('scope-object-view')).toHaveCount(1)
  await expect(page.getByTestId('scope-object-view')).toBeVisible()
  await page.getByTestId('binding-f0:meta').hover()
  await expect(page.locator('[data-testid=store-reference-overlay] > path')).toBeVisible()
  await page.getByRole('tab', { name: 'Code', exact: true }).click()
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

test('a sparse grid keeps the same array coordinates when a gap is filled and replayed', async ({ page }) => {
  await openStore(page, `/** @viz-layout grid 3 */
const board = [10, , 12, 20, 21, 22];
const alias = board;
let i = 2;
alias[i++] += 1;
board[1] = 11;
console.log(board[2], i);`)
  const grid = page.getByTestId('ds-item-#1')
  const cell = (index: number) => grid.locator(`[data-field-addr="#1[${index}]"]`)
  await stepUntil(page, async () => await cell(2).isVisible() && await cell(2).textContent() === '13')
  async function checkBoard(filled: boolean) {
    await expect(cell(1)).toHaveCount(filled ? 1 : 0)
    await expect(cell(2)).toHaveText('13')
    const [first, third, fourth, sixth] = await Promise.all([0, 2, 3, 5].map(index => cell(index).boundingBox()))
    expect(third!.y).toBeCloseTo(first!.y)
    expect(fourth!.y).toBeGreaterThan(first!.y)
    expect(fourth!.x).toBeCloseTo(first!.x)
    expect(sixth!.x).toBeCloseTo(third!.x)
  }
  await checkBoard(false)
  await page.getByTestId('btn-step').click()
  await checkBoard(true)
  await page.getByTestId('btn-step-back').click()
  await checkBoard(false)
  await page.getByTestId('btn-step').click()
  await checkBoard(true)
})

test('oversized grids show stored indices and recover their layout on Step Back', async ({ page }) => {
  await openStore(page, `/** @viz-layout grid 3 */
const board = [10, , 12];
board[599] = 7;
/** @viz-layout grid 1000 */
const wide = [1, , 3];
console.log(board.length);`)
  const board = page.getByTestId('ds-item-#1')
  const binding = page.getByTestId('ds-item-f0:board')
  const third = board.locator('[data-field-addr="#1[2]"]')
  await stepUntil(page, () => third.isVisible())
  await expect(third).toHaveText('12')

  async function cardsAreSeparate() {
    const [a, b] = await Promise.all([board.boundingBox(), binding.boundingBox()])
    return a && b && (a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y)
  }
  async function checkList() {
    await expect(board).toContainText('Array[600]')
    await expect(board.locator('[data-field-addr]')).toHaveCount(3)
    await expect(third).toContainText('[2]')
    await expect(board.locator('[data-field-addr="#1[599]"]')).toContainText('[599]')
    await expect.poll(cardsAreSeparate).toBe(true)
  }
  await page.getByTestId('btn-step').click()
  await checkList()
  await page.getByTestId('btn-step-back').click()
  await expect(board).toContainText('Array[3]')
  await expect(third).toHaveText('12')
  await expect.poll(cardsAreSeparate).toBe(true)

  await binding.hover()
  const box = (await binding.boundingBox())!
  const transform = () => binding.evaluate(el => el.style.transform)
  const original = await transform()
  await page.mouse.down()
  await page.mouse.move(box.x + 150, box.y + 40, { steps: 10 })
  await page.mouse.up()
  const dropped = await transform()
  expect(dropped).not.toBe(original)
  await page.getByTestId('btn-step').click()
  await checkList()
  expect(await transform()).toBe(dropped)
  await page.getByTestId('btn-step').click()
  await expect(page.getByTestId('ds-item-#2')).toContainText('[2]')
})
