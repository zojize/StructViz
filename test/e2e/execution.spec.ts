import type { Page } from '@playwright/test'
import { expect, test } from '@playwright/test'

async function openProgram(page: Page, language: string, code: string) {
  await page.addInitScript(({ language, code }) => {
    localStorage.setItem('selected-language', language)
    localStorage.setItem('code', code)
  }, { language, code })
  await page.goto('/')
  await expect(page.getByTestId('btn-step')).toHaveAttribute('data-ready', 'true')
  return page.getByTestId('btn-step')
}

test('Step Back restores the last statement, a returned call, aliases and their highlights', async ({ page }) => {
  const step = await openProgram(page, 'javascript', `const shared = { count: 1 };
function add(item) {
  item.count++;
  return item;
}
const result = add(shared);
console.log(result.count);`)
  const back = page.getByRole('button', { name: 'Step Back', exact: true })
  const output = page.getByTestId('terminal-panel')
  const reads = page.locator('.monaco-editor .operand-read')
  const writes = page.locator('.monaco-editor .operand-write')
  await expect(back).toBeDisabled()
  await page.getByTestId('btn-run').click()
  await expect(output).toContainText('2')
  await expect(page.getByTestId('btn-run')).toBeVisible()
  await expect(reads).toHaveCount(0)

  await back.press('Enter')
  await expect(reads).toHaveText(['result', 'count'])
  await expect(output).toContainText('2')
  await back.click()
  await expect(output).toHaveCount(0)
  await expect(writes).toHaveText('result')
  await back.click()
  const returned = page.getByRole('button', { name: 'Return value #1', exact: true })
  await expect(returned).toBeVisible()
  await returned.hover()
  await expect(page.getByTestId('scope-layer-reference')).toHaveCount(1)
  await expect(reads).toHaveText('item')
  await back.click()
  await expect(returned).toHaveCount(0)
  await expect(page.getByRole('button', { name: '#1.count: 2' })).toHaveAttribute('data-store-access', 'read write')
  await expect(writes).toHaveText('count')
  await back.click()
  await expect(page.getByRole('button', { name: '#1.count: 1' })).toBeVisible()
  await expect(page.getByRole('navigation', { name: 'Call stack' })).toHaveCount(0)
  await step.click()
  await expect(page.getByRole('button', { name: '#1.count: 2' })).toBeVisible()
  await back.click()
  await back.click()
  await expect(back).toBeDisabled()
  await expect(page.locator('[data-token-key], .monaco-editor .operand-write')).toHaveCount(0)
  await step.click()
  await expect(page.getByRole('button', { name: '#1.count: 1' })).toBeVisible()
})

test('stepping back from a failed operation removes its partial writes and error', async ({ page }) => {
  const step = await openProgram(page, 'javascript', 'let n = 1; console.log(n); console.log(n++, missing);')
  const back = page.getByTestId('btn-step-back')
  const error = page.getByRole('alert').filter({ hasText: 'missing' })
  const n = page.locator('[data-token-key="f0/f0:n"]')
  for (let i = 0; i < 3; i++) await step.click()
  await expect(error).toBeVisible()
  await expect(n).toContainText('2')
  await back.click()
  await expect(n).toContainText('1')
  await expect(error).toHaveCount(0)
  await expect(page.locator('.monaco-editor .execution-error')).toHaveCount(0)
  await expect(page.locator('.monaco-editor .operand-read')).toHaveText('n')
  await expect(page.getByTestId('terminal-panel')).toContainText('1')
  await step.click()
  await expect(error).toBeVisible()
  await back.click()
  await back.click()
  await expect(page.getByTestId('terminal-panel')).toHaveCount(0)
  await page.getByTestId('btn-reset').click()
  await expect(back).toBeDisabled()
})

test('Step Back pauses a run and is available only for the current program and supported language', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('sim-speed', '1500'))
  const step = await openProgram(page, 'javascript', 'let n = 1; n++; n++;')
  const back = page.getByTestId('btn-step-back')
  const n = page.locator('[data-token-key="f0/f0:n"]')
  await step.click()
  await page.getByTestId('btn-run').click()
  await expect(n).toContainText('2')
  await back.click()
  await expect(page.getByTestId('btn-run')).toBeVisible()
  await expect(n).toContainText('1')
  await page.locator('.monaco-editor .view-lines').click()
  await page.keyboard.press('ControlOrMeta+A')
  await page.keyboard.insertText('const m = 12;')
  await expect(back).toBeDisabled()
  await step.click()
  await expect(back).toBeEnabled()
  await page.getByTestId('template-picker').click()
  await page.getByRole('button', { name: 'scope-layers', exact: true }).click()
  await expect(back).toBeDisabled()
  await step.click()
  await expect(back).toBeEnabled()
  for (const language of ['cpp', 'mips', 'javascript']) {
    await page.getByRole('combobox').selectOption(language)
    if (language === 'javascript')
      await expect(back).toBeDisabled()
    else
      await expect(back).toHaveCount(0)
  }
})

for (const [language, source] of [
  ['cpp', 'int main() { int a[2]; int i = 1; a[i] = 4; int *ptr = &a[1]; *ptr = 5; }'],
  ['javascript', 'const a = [0, 0]; let i = 1; a[i] = 4; a[1]++;'],
]) {
  test(`${language} marks a write to the slot without marking the index as written`, async ({ page }) => {
    const step = await openProgram(page, language, source)
    for (let i = 0; i < 3; i++) await step.click()
    const reads = page.locator('.monaco-editor .operand-read')
    const writes = page.locator('.monaco-editor .operand-write')
    await expect(writes).toHaveText(['[', ']'])
    await expect(reads).toHaveText(language === 'cpp' ? ['i'] : ['a', 'i'])
    await step.click()
    if (language === 'cpp') {
      await step.click()
      await expect(reads).toHaveText('ptr')
      await expect(writes).toHaveText('*')
    }
    else {
      await expect(writes).toHaveText(['[', '1', ']'])
      await expect(page.locator('.store-field[data-store-access="read write"]')).toHaveCount(1)
    }
    await page.locator('.monaco-editor .view-lines').click()
    await page.keyboard.press('ControlOrMeta+A')
    await page.keyboard.insertText(language === 'cpp' ? 'int main() { int n = 10; }' : 'const n = 10;')
    await expect(reads).toHaveCount(0)
    await expect(writes).toHaveCount(0)
    await expect(page.locator('[data-store-access], [data-testid^="ds-item-"]')).toHaveCount(0)
    await step.click()
    await expect(writes).toHaveText('n')
  })
}

test('editing a failed program clears the error and the previous highlights', async ({ page }) => {
  const step = await openProgram(page, 'javascript', 'let n = 0; console.log(n++, unknown);')
  await step.click()
  await step.click()
  await expect(page.getByRole('alert').filter({ hasText: 'unknown' })).toBeVisible()
  await expect(page.locator('.monaco-editor .view-lines .execution-error')).toHaveText('unknown')
  await expect(page.getByTestId('terminal-panel')).toHaveCount(0)
  await expect(page.locator('.binding-value[data-store-access="read write"]')).toHaveCount(1)
  await page.locator('.monaco-editor .view-lines').click()
  await page.keyboard.press('ControlOrMeta+A')
  await page.keyboard.insertText('let n = 1;')
  await expect(page.getByRole('alert').filter({ hasText: 'unknown' })).toHaveCount(0)
  await expect(page.locator('[data-store-access], .monaco-editor .execution-error')).toHaveCount(0)
})

test('preserves prior output separately when the following statement fails', async ({ page }) => {
  const step = await openProgram(page, 'javascript', 'console.log(123); console.log(unknown);')
  await step.click()
  await step.click()
  const terminal = page.getByTestId('terminal-panel')
  await expect(terminal).toContainText('123')
  await expect(terminal).not.toContainText('unknown')
  await expect(page.getByRole('alert').filter({ hasText: 'unknown' })).toBeVisible()
})

test('a null dereference identifies the failing expression below the visible area', async ({ page }) => {
  const step = await openProgram(page, 'cpp', `int main() {
  int *p = nullptr;
${'\n'.repeat(110)}
  return *p;
}`)
  await step.click()
  await step.click()
  const span = page.locator('.monaco-editor .view-lines .execution-error')
  await expect(span.first()).toBeInViewport()
  expect((await span.allTextContents()).join('')).toBe('*p')
})

test('MIPS keeps input registers distinct from observed register changes', async ({ page }) => {
  const step = await openProgram(page, 'mips', `.text
.globl main
main:
  li $t0, 42
  addiu $t0, $t0, 1
  addiu $t1, $t0, 0
  addiu $t1, $t0, 0
  li $v0, 10
  syscall`)
  const t0 = page.getByTestId('register-row-$t0')
  const t1 = page.getByTestId('register-row-$t1')
  await expect(t0).toBeVisible()
  for (let i = 0; i < 15 && await t0.getAttribute('data-access') !== 'read write'; i++)
    await step.click()
  await expect(t0).toHaveAccessibleDescription('Read and changed')
  await expect(t0).toContainText('43')
  await step.click()
  await expect(t0).toHaveAttribute('data-access', 'read')
  await expect(t1).toHaveAttribute('data-access', 'write')
  await step.click()
  await expect(t0).toHaveAttribute('data-access', 'read')
  await expect(t1).toHaveAttribute('data-access', '')
})
