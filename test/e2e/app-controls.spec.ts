import type { Page } from '@playwright/test'
import { expect, test } from '@playwright/test'
import { sharedProgramUrl } from '../../src/language-support/sharedProgram'
import { captureClipboard } from './clipboard'

async function ready(page: Page) {
  await expect(page.getByTestId('btn-step')).toHaveAttribute('data-ready', 'true', { timeout: 20_000 })
  await expect(page.locator('.monaco-editor')).toBeVisible()
}

test('playback and language controls fit phone widths and remain operable', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('selected-language', 'javascript'))
  await page.goto('/')
  await ready(page)
  for (const width of [390, 320, 600]) {
    await page.setViewportSize({ width, height: 844 })
    const clipped = await page.locator('.app-controls :is(button, select, input)').evaluateAll(elements => elements.filter((element) => {
      const rect = element.getBoundingClientRect()
      return rect.width > 0 && (rect.left < 0 || rect.right > innerWidth + 1)
    }).map(element => element.getAttribute('aria-label') ?? element.textContent))
    expect(clipped).toEqual([])
    await page.getByTestId('btn-step').click()
    await page.getByTestId('btn-reset').click()
  }
})

test('help contains keyboard focus, dismisses with Escape and restores its trigger', async ({ page }) => {
  await page.goto('/')
  await ready(page)
  const trigger = page.getByRole('button', { name: 'How to use', exact: true })
  await trigger.click()
  const dialog = page.getByRole('dialog', { name: 'How to use' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Close help' })).toBeFocused()
  await page.getByRole('combobox').evaluate(element => (element as HTMLElement).focus())
  expect(await page.evaluate(() => !!document.activeElement?.closest('dialog'))).toBe(true)
  await page.keyboard.press('Shift+Tab')
  expect(await page.evaluate(() => document.activeElement === document.body || !!document.activeElement?.closest('dialog'))).toBe(true)
  await page.keyboard.press('Escape')
  await expect(dialog).not.toBeVisible()
  await expect(trigger).toBeFocused()
  await trigger.click()
  await dialog.getByRole('button', { name: 'Close help' }).click()
  await expect(dialog).not.toBeVisible()
  await expect(trigger).toBeFocused()
})

test('help fallback dismisses only when press and release are outside', async ({ page }) => {
  await page.addInitScript(() => Reflect.deleteProperty(HTMLDialogElement.prototype, 'closedBy'))
  await page.goto('/')
  await ready(page)
  await page.getByRole('button', { name: 'How to use', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'How to use' })
  // Disable native light dismiss to exercise only the fallback in this browser.
  await dialog.evaluate(element => element.removeAttribute('closedby'))
  const box = (await dialog.boundingBox())!
  await page.mouse.move(box.x + 12, box.y + 12)
  await page.mouse.down()
  await page.mouse.move(2, 2)
  await page.mouse.up()
  await expect(dialog).toBeVisible()
  await page.mouse.click(2, 2)
  await expect(dialog).not.toBeVisible()
})

for (const language of ['javascript', 'mips']) {
  test(`a shared ${language} program opens in a fresh browser with its language and source`, async ({ page, browser }) => {
    const source = language === 'javascript' ? 'const shareSentinel = {value: 731};' : '.text\n.globl main\nmain:\nli $t0, 731\nli $v0, 10\nsyscall'
    await captureClipboard(page)
    await page.addInitScript(({ language, source }) => {
      localStorage.setItem('selected-language', language)
      localStorage.setItem('code', source)
    }, { language, source })
    await page.goto('/')
    await ready(page)
    await page.getByRole('button', { name: 'Copy share link' }).click()
    const url = page.url()
    await expect.poll(() => page.evaluate(() => sessionStorage.getItem('copied'))).toBe(url)
    expect(new URL(url).searchParams.get('language')).toBe(language)
    const context = await browser.newContext()
    try {
      const recipient = await context.newPage()
      await recipient.goto(url)
      await ready(recipient)
      await expect(recipient.getByRole('combobox')).toHaveValue(language)
      const lines = recipient.locator('.monaco-editor .view-line')
      await expect(lines).toHaveText(source.split('\n'))
      await recipient.getByTestId('btn-step').click()
      await expect(lines).toHaveText(source.split('\n'))
      expect(await recipient.evaluate(id => localStorage.getItem(`draft:${id}`), language)).toBeNull()
      expect(await recipient.evaluate(() => localStorage.getItem('selected-language'))).toBeNull()
    }
    finally {
      await context.close()
    }
  })
}

for (const payload of ['%25', 'garbage']) {
  test(`invalid shared payload ${payload} preserves saved code and leaves the app usable`, async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    await page.addInitScript(() => {
      localStorage.setItem('selected-language', 'javascript')
      localStorage.setItem('code', 'const saved = {value: 31};')
    })
    await page.goto(`?code=${payload}`)
    await ready(page)
    await expect(page.getByRole('alert').filter({ hasText: 'Your current code has been kept' })).toBeVisible()
    await expect(page.locator('.monaco-editor .view-lines')).toHaveText('const saved = {value: 31};')
    await page.getByTestId('btn-step').click()
    const visualize = page.getByRole('button', { name: 'Visualize', exact: true })
    if (await visualize.isVisible())
      await visualize.click()
    await expect(page.locator('[data-token-key="f0/f0:saved"]')).toBeVisible()
    expect(errors).toEqual([])
  })
}

test('an empty shared program stays empty after initialization', async ({ page, baseURL }) => {
  await page.goto(sharedProgramUrl(baseURL!, '', 'javascript'))
  await ready(page)
  await expect(page.locator('.monaco-editor .view-line')).toHaveText('')
  expect(await page.evaluate(() => localStorage.getItem('draft:javascript'))).toBeNull()
})

test.describe('touch controls', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 320, height: 844 } })
  test('playback fits with finger-sized targets on a narrow touchscreen', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('selected-language', 'javascript'))
    await page.goto('/')
    await ready(page)
    const controls = page.locator('.app-controls :is(button, select, input)')
    const invalid = await controls.evaluateAll(elements => elements.filter((element) => {
      const rect = element.getBoundingClientRect()
      return rect.width > 0 && (rect.left < 0 || rect.right > innerWidth + 1 || rect.width < 44 || rect.height < 44)
    }).map(element => element.getAttribute('aria-label') ?? element.textContent))
    expect(invalid).toEqual([])
    const step = page.getByTestId('btn-step')
    await step.tap()
    await step.tap()
    await page.getByRole('slider', { name: 'Execution timeline' }).tap()
    await expect(step).toHaveAttribute('data-step', '1')
    const back = page.getByRole('button', { name: 'Step Back', exact: true })
    await back.tap()
    await expect(back).toBeDisabled()
    await page.getByTestId('btn-reset').tap()
  })
})
