import type { Locator, Page } from '@playwright/test'
import { expect, test } from '@playwright/test'

async function openLayers(page: Page, code: string) {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.addInitScript((source) => {
    localStorage.setItem('selected-language', 'javascript')
    localStorage.setItem('selected-js-template', 'scope-and-objects')
    localStorage.setItem('scope-view', 'layers')
    localStorage.setItem('sim-speed', '50')
    localStorage.setItem('code', source)
  }, code)
  await page.goto('/')
  await expect(page.getByTestId('btn-step')).toHaveAttribute('data-ready', 'true')
  await expect(page.getByTestId('scope-layers-view')).toBeVisible()
}

async function stepUntil(page: Page, predicate: () => Promise<boolean>) {
  for (let i = 0; i < 160 && !await predicate(); i++)
    await page.getByTestId('btn-step').click()
  expect(await predicate()).toBe(true)
}

function token(page: Page, loc: string, frame = 'f0') {
  return page.locator(`[data-token-key="${frame}/${loc}"]`)
}

async function position(locator: Locator) {
  return locator.evaluate(element => (element as HTMLElement).style.transform || element.getAttribute('transform'))
}

function layerArrows(page: Page) {
  return page.getByTestId('scope-layer-reference')
}

test('real bindings trace, rebind and become null while collected objects disappear', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await openLayers(page, 'let original = {value: 1};\nlet alias = original;\nalias = {value: 1};\noriginal = null;\nalias = null;')
  const alias = token(page, 'f0:alias')
  await stepUntil(page, () => alias.isVisible())
  await alias.hover()
  await expect(layerArrows(page)).toHaveCount(1)
  await expect(page.locator('.monaco-editor .bg-cyan-500')).toHaveCount(3)
  await expect(token(page, '#1').getByTestId('object-card-#1')).toHaveClass(/ring-orange/)
  await alias.click()
  await page.mouse.move(600, 60)
  await expect(page.getByRole('button', { name: 'Clear pin ×', exact: true })).toBeVisible()
  await page.getByTestId('btn-step').click()
  await expect(alias).toContainText('#2')
  await expect(token(page, '#2').getByTestId('object-card-#2')).toHaveClass(/ring-orange/)
  await expect(page.locator('[data-testid^="object-card-"]')).toHaveCount(2)
  await page.getByTestId('btn-step').click()
  await expect(token(page, '#1')).toHaveCount(0)
  await token(page, 'f0:original').hover()
  await expect(layerArrows(page)).toHaveCount(0)
  await page.mouse.move(600, 60)
  await page.getByTestId('btn-step').click()
  await expect(alias).toContainText('null')
  await expect(layerArrows(page)).toHaveCount(0)
  await expect(page.locator('[data-testid^="object-card-"]')).toHaveCount(0)
  await page.getByTestId('btn-reset').click()
  await expect(page.getByRole('button', { name: 'Clear pin ×', exact: true })).toHaveCount(0)
  await expect(page.locator('[data-token-key]')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('nested calls project shared globals, isolate shadowed names and preserve escaped objects', async ({ page }) => {
  await openLayers(page, `const shared = { count: 0 };
let escaped = null;
shared.self = shared;
function nested(obj) { obj.count = 2; }
function inspect(obj) {
  let alias = obj;
  {
    const alias = { note: "saved" };
    nested(obj);
    escaped = alias;
  }
  return obj;
}
{ const marker = "module"; inspect(shared); }
console.log(escaped.note);`)
  const shadow = page.locator('[data-token-key^="f1/"][data-loc-key$=":alias"]').filter({ hasText: '#2' })
  await stepUntil(page, () => shadow.isVisible())
  await shadow.hover()
  await expect(page.locator('.monaco-editor .bg-cyan-500')).toHaveCount(2)
  await expect(layerArrows(page)).toHaveCount(1)
  await expect(page.locator('[data-frame-key][data-active="true"]')).toHaveCount(1)
  await expect(page.locator('[data-frame-key="f1"]')).toHaveAttribute('data-active', 'true')
  await expect(page.getByTestId('object-card-#1')).toHaveCount(2)
  await expect(page.getByTestId('object-card-#2')).toHaveCount(1)
  await expect(page.locator('[data-token-key^="f1/"][data-loc-key$=":marker"]')).toHaveCount(0)
  await token(page, '#1', 'f1').getByRole('button', { name: '#1.self: #1', exact: true }).hover()
  await expect(layerArrows(page)).toHaveCount(1)
  const loop = layerArrows(page).locator('path[stroke]:not([stroke="transparent"])')
  const coordinates = (await loop.getAttribute('d'))!.match(/-?\d+(?:\.\d+)?/g)!.map(Number)
  expect(coordinates[0]).toBe(coordinates[6])
  expect(coordinates[2]).toBeGreaterThan(coordinates[0])
  expect(coordinates[1]).not.toBe(coordinates[7])

  await stepUntil(page, () => page.locator('[data-frame-key="f2"]').isVisible())
  await expect(page.locator('[data-frame-key][data-active="true"]')).toHaveCount(1)
  await expect(page.locator('[data-frame-key="f2"]')).toHaveAttribute('data-active', 'true')
  await expect(page.getByTestId('object-card-#1')).toHaveCount(3)
  await expect(page.locator('[data-token-key^="f2/"][data-loc-key$=":alias"]')).toHaveCount(0)
  await stepUntil(page, async () => !await page.locator('[data-frame-key="f2"]').isVisible())
  await expect(page.locator('[data-frame-key="f1"]')).toHaveAttribute('data-active', 'true')
  await expect(token(page, '#1').getByRole('button', { name: '#1.count: 2', exact: true })).toBeVisible()

  await stepUntil(page, async () => (await token(page, 'f0:escaped').textContent())?.includes('#2') ?? false)
  await expect(page.getByTestId('object-card-#2')).toHaveCount(2)
  await shadow.click()
  await page.mouse.move(600, 60)
  await stepUntil(page, async () => !await page.locator('[data-frame-key="f1"]').isVisible())
  await expect(page.getByRole('button', { name: 'Clear pin ×', exact: true })).toHaveCount(0)
  await expect(page.getByTestId('object-card-#2')).toHaveCount(1)
  await expect(token(page, '#2')).toContainText('saved')
})

test('native tall object cards fit their scope and retain dragged positions across steps', async ({ page }) => {
  await openLayers(page, `const root = { value: 0 };
{
  const tall = { a: 1, b: 2, c: 3, d: 4, e: 5, f: 6, g: 7, h: 8, i: 9, j: 10, k: 11, l: 12 };
  let p = 1;
  let q = 2;
  let r = 3;
  p = 2;
  q = 3;
}`)
  await stepUntil(page, () => page.locator('[data-loc-key$=":r"]').isVisible())
  const object = token(page, '#2')
  const card = object.getByTestId('object-card-#2')
  await expect(card.locator('[data-field-addr]')).toHaveCount(12)
  await card.getByRole('button', { name: '#2.l: 12', exact: true }).scrollIntoViewIfNeeded()
  await expect(card.getByRole('button', { name: '#2.l: 12', exact: true })).toBeInViewport()
  await card.getByRole('button', { name: 'Inspect Object #2', exact: true }).scrollIntoViewIfNeeded()
  const scope = page.locator('[data-frame-key="f0"] [data-scope-key="f0:s1"]')
  const cardBox = (await object.locator('[data-scope-scroll]').boundingBox())!
  const scopeBox = (await scope.boundingBox())!
  expect(cardBox.x).toBeGreaterThanOrEqual(scopeBox.x)
  expect(cardBox.y).toBeGreaterThanOrEqual(scopeBox.y)
  expect(cardBox.x + cardBox.width).toBeLessThanOrEqual(scopeBox.x + scopeBox.width + 1)
  expect(cardBox.y + cardBox.height).toBeLessThanOrEqual(scopeBox.y + scopeBox.height + 1)
  const original = await position(object)
  const handleBox = (await object.getByRole('button', { name: 'Move Object #2', exact: true }).boundingBox())!
  await page.mouse.move(handleBox.x + 20, handleBox.y + 12)
  await page.mouse.down()
  await page.mouse.move(handleBox.x + 75, handleBox.y + 36, { steps: 10 })
  await page.mouse.up()
  const dropped = await position(object)
  expect(dropped).not.toBe(original)
  await page.getByTestId('btn-step').click()
  await expect.poll(() => position(object)).toBe(dropped)
  await expect(page.getByRole('button', { name: 'Clear pin ×', exact: true })).toHaveCount(0)
})

test('switching representation and responsive layouts preserves the live state', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await openLayers(page, 'const item = {value: 7};\nlet alias = item;\nalias.value = 8;')
  await stepUntil(page, () => token(page, 'f0:alias').isVisible())
  await page.getByRole('button', { name: 'Inspector', exact: true }).click()
  await expect(page.getByTestId('scope-object-view')).toBeVisible()
  await expect(page.getByTestId('binding-f0:alias')).toContainText('#1')
  await page.getByRole('button', { name: 'Scope layers', exact: true }).click()
  await expect(token(page, 'f0:alias')).toContainText('#1')
  await page.setViewportSize({ width: 600, height: 900 })
  await page.getByRole('button', { name: 'Visualize', exact: true }).click()
  await expect(page.getByTestId('scope-layers-view')).toHaveCount(1)
  await expect(page.getByTestId('scope-layers-view')).toBeVisible()
  await token(page, 'f0:alias').hover()
  await expect(layerArrows(page)).toHaveCount(1)
  await page.getByRole('button', { name: 'Code', exact: true }).click()
  await expect(page.locator('.monaco-editor')).toBeVisible()
  await page.setViewportSize({ width: 1440, height: 1000 })
  await expect(page.locator('.monaco-editor')).toBeVisible()
  await expect(page.getByTestId('scope-layers-view')).toHaveCount(1)
  await page.getByRole('combobox').selectOption('cpp')
  await expect(page.getByTestId('scope-layers-view')).toHaveCount(0)
  await expect(page.getByTestId('btn-step')).toHaveAttribute('data-ready', 'true')
  expect(errors).toEqual([])
})

test('editing real source and changing templates clears stale inspection state', async ({ page }) => {
  await openLayers(page, 'let oldValue = {value: 1};\nconsole.log(oldValue.value);')
  const old = token(page, 'f0:oldValue')
  await stepUntil(page, () => old.isVisible())
  await old.click()
  await page.locator('.monaco-editor .view-lines').click()
  await page.keyboard.press('ControlOrMeta+A')
  await page.keyboard.insertText('const replacement = { value: 99 };')
  await expect(page.getByRole('button', { name: 'Clear pin ×', exact: true })).toHaveCount(0)
  await stepUntil(page, () => token(page, 'f0:replacement').isVisible())
  await expect(old).toHaveCount(0)
  await expect(token(page, '#1')).toContainText('99')
  await token(page, 'f0:replacement').click()
  await page.getByTestId('template-picker').click()
  await page.getByTestId('template-linked-list').click()
  await expect(page.getByRole('button', { name: 'Clear pin ×', exact: true })).toHaveCount(0)
  await expect(token(page, 'f0:replacement')).toHaveCount(0)
  await expect(page.locator('[data-testid^="object-card-"]')).toHaveCount(0)
})

test('dragging responds immediately after collection shrinks a scope boundary', async ({ page }) => {
  await openLayers(page, 'let wide = {a: 1};\nlet small = {n: 1};\nwide = null;\nsmall.n = 2;\nsmall.n = 3;')
  const small = token(page, '#2')
  await stepUntil(page, () => token(page, 'f0:small').isVisible())
  await expect(page.locator('[data-testid^="object-card-"]')).toHaveCount(2)
  const handle = small.getByRole('button', { name: 'Move Object #2', exact: true })
  const firstBox = (await handle.boundingBox())!
  await page.mouse.move(firstBox.x + 20, firstBox.y + 12)
  await page.mouse.down()
  await page.mouse.move(firstBox.x + 270, firstBox.y + 12, { steps: 12 })
  await page.mouse.up()
  await page.getByTestId('btn-step').click()
  await expect(token(page, '#1')).toHaveCount(0)
  const before = Number((await position(small))!.match(/translate\(([-\d.]+)px/)![1])
  const secondBox = (await handle.boundingBox())!
  await page.mouse.move(secondBox.x + 20, secondBox.y + 12)
  await page.mouse.down()
  await page.mouse.move(secondBox.x, secondBox.y + 12, { steps: 8 })
  await page.mouse.up()
  const after = Number((await position(small))!.match(/translate\(([-\d.]+)px/)![1])
  expect(after).toBeLessThan(before)
  expect(after).toBeGreaterThan(before - 100)
  const dropped = await position(small)
  await page.getByTestId('btn-step').click()
  await expect.poll(() => position(small)).toBe(dropped)
  await handle.focus()
  await page.keyboard.press('ArrowLeft')
  const afterKeyboard = Number((await position(small))!.match(/translate\(([-\d.]+)px/)![1])
  expect(afterKeyboard).toBeLessThan(after)
  await handle.click()
  await page.getByRole('button', { name: 'Move right', exact: true }).click()
  const afterClick = Number((await position(small))!.match(/translate\(([-\d.]+)px/)![1])
  expect(afterClick).toBeGreaterThan(afterKeyboard)
})

test('releasing a drag outside the canvas does not leave the card attached to the pointer', async ({ page }) => {
  await openLayers(page, 'let wide = {a: 1};\nlet small = {n: 1};\nsmall.n = 2;')
  const small = token(page, '#2')
  await stepUntil(page, () => token(page, 'f0:small').isVisible())
  const handle = small.getByRole('button', { name: 'Move Object #2', exact: true })
  const box = (await handle.boundingBox())!
  await page.mouse.move(box.x + 20, box.y + 12)
  await page.mouse.down()
  await page.mouse.move(200, box.y + 12)
  await page.mouse.up()
  const released = await position(small)
  await page.mouse.move(box.x + 40, box.y + 20)
  await page.mouse.move(box.x + 60, box.y + 30)
  await expect.poll(() => position(small)).toBe(released)
  await expect(page.getByRole('button', { name: 'Clear pin ×', exact: true })).toHaveCount(0)
})

test('tabbing to an offscreen binding keeps its reference arrow on the target', async ({ page }) => {
  await openLayers(page, 'const shared = {value: 1};\nfunction visit(obj, n) { if (n > 0) visit(obj, n - 1); return obj; }\nconst result = visit(shared, 2);')
  await stepUntil(page, async () => await page.locator('[data-frame-key]').count() === 4)
  await page.getByRole('button', { name: 'All calls', exact: true }).click()
  for (let i = 0; i < 5; i++)
    await page.getByTitle('Zoom in', { exact: true }).click()
  const binding = token(page, 'f3:obj', 'f3')
  const before = await page.locator('.scope-content').getAttribute('style')
  await binding.getByRole('button', { name: 'Move obj', exact: true }).evaluate(element => element.focus({ preventScroll: true }))
  await page.keyboard.press('Tab')
  await expect(binding.locator('.binding-value')).toBeFocused()
  await expect(binding.locator('.binding-value')).toBeInViewport()
  await expect(page.locator('.scope-content')).not.toHaveAttribute('style', before!)
  await expect(layerArrows(page)).toHaveCount(1)
  await expect.poll(async () => {
    return layerArrows(page).locator('path[stroke]:not([stroke="transparent"])').evaluate((element) => {
      const path = element as SVGPathElement
      const point = path.getPointAtLength(path.getTotalLength()).matrixTransform(path.getScreenCTM()!)
      const target = document.querySelector('[data-token-key="f3/#1"] [data-scope-scroll]')!.getBoundingClientRect()
      return point.x >= target.left - 1 && point.x <= target.right + 1 && point.y >= target.top - 1 && point.y <= target.bottom + 1
    })
  }).toBe(true)
})

test('collecting a pressed card releases capture so other cards can still be dragged', async ({ page }) => {
  await openLayers(page, 'let removed = {value: 1};\nconst kept = {value: 2};\nremoved = null;\nkept.value = 3;')
  await stepUntil(page, () => token(page, 'f0:kept').isVisible())
  const removed = token(page, '#1')
  const handle = removed.getByRole('button', { name: 'Move Object #1', exact: true })
  const box = (await handle.boundingBox())!
  await page.mouse.move(box.x + 20, box.y + 12)
  await page.mouse.down()
  // Run can advance while the pointer is held; trigger the same Step action.
  await page.getByTestId('btn-step').evaluate(element => (element as HTMLElement).click())
  await expect(removed).toHaveCount(0)
  await page.mouse.move(200, 300)
  await page.mouse.up()
  const kept = token(page, '#2')
  const before = await position(kept)
  const keptBox = (await kept.getByRole('button', { name: 'Move Object #2', exact: true }).boundingBox())!
  await page.mouse.move(keptBox.x + 20, keptBox.y + 12)
  await page.mouse.down()
  await page.mouse.move(keptBox.x + 60, keptBox.y + 12, { steps: 8 })
  await page.mouse.up()
  expect(await position(kept)).not.toBe(before)
})

test.describe('touch interaction', () => {
  test.use({ hasTouch: true })

  test('swiping scrolls object fields while modifier-wheel still zooms the canvas', async ({ page }) => {
    await openLayers(page, 'const tall = {a:1,b:2,c:3,d:4,e:5,f:6,g:7,h:8,i:9,j:10,k:11,l:12,m:13,n:14,o:15,p:16};\nlet alias = tall;\nalias.a = 2;')
    await stepUntil(page, () => token(page, 'f0:alias').isVisible())
    const object = token(page, '#1')
    const scroll = object.locator('[data-scope-scroll]')
    const original = await position(object)
    const box = (await scroll.boundingBox())!
    const cdp = await page.context().newCDPSession(page)
    const x = box.x + box.width / 2
    const y = box.y + box.height - 30
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
    for (let i = 1; i <= 12; i++) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - i * 10 }] })
      await page.waitForTimeout(16)
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await expect.poll(() => scroll.evaluate(element => element.scrollTop)).toBeGreaterThan(50)
    await expect.poll(() => position(object)).toBe(original)
    await scroll.getByRole('button', { name: '#1.p: 16', exact: true }).scrollIntoViewIfNeeded()
    await expect(scroll.getByRole('button', { name: '#1.p: 16', exact: true })).toBeInViewport()
    const before = await page.locator('.scope-content').getAttribute('style')
    await page.mouse.move(x, box.y + 60)
    await page.keyboard.down('Control')
    await page.mouse.wheel(0, -100)
    await page.keyboard.up('Control')
    await expect(page.locator('.scope-content')).not.toHaveAttribute('style', before!)
    await cdp.detach()
  })
})

test('all calls fits a deep recursive stack and active call enlarges its frame', async ({ page }) => {
  await openLayers(page, 'function visit(n) { const local = {value: n}; if (n > 0) visit(n - 1); return local; }\nconst result = visit(8);')
  await stepUntil(page, async () => await page.locator('[data-frame-key]').count() === 10)
  await expect(page.locator('[data-frame-key][data-active="true"]')).toHaveCount(1)
  await page.getByRole('button', { name: 'All calls', exact: true }).click()
  await expect(page.getByRole('button', { name: 'All calls', exact: true })).toHaveAttribute('aria-pressed', 'true')
  async function clippedFrames(activeOnly = false) {
    return page.locator(activeOnly ? '[data-frame-key][data-active="true"]' : '[data-frame-key]').evaluateAll((elements) => {
      const viewport = document.querySelector('.scope-viewport')!.getBoundingClientRect()
      return elements.filter((element) => {
        const rect = element.getBoundingClientRect()
        return rect.width <= 0 || rect.height <= 0 || rect.left < viewport.left - 1 || rect.right > viewport.right + 1 || rect.top < viewport.top - 1 || rect.bottom > viewport.bottom + 1
      }).map(element => element.getAttribute('data-frame-key'))
    })
  }
  await expect.poll(() => clippedFrames()).toEqual([])
  const active = page.locator('[data-frame-key][data-active="true"]')
  const overviewWidth = (await active.boundingBox())!.width
  await page.getByRole('button', { name: 'Active call', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Active call', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(async () => (await active.boundingBox())!.width).toBeGreaterThan(overviewWidth)
  await expect.poll(() => clippedFrames(true)).toEqual([])
})
