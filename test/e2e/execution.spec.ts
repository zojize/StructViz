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

function timeline(page: Page) {
  return page.getByRole('slider', { name: 'Execution timeline' })
}

test('dragging pauses execution, previews without seeking and commits once on release', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('sim-speed', '1500'))
  const step = await openProgram(page, 'javascript', `let x = 0;\n${'x++;\n'.repeat(12)}`)
  const range = timeline(page)
  const run = page.getByTestId('btn-run')
  const x = page.locator('[data-token-key="f0/f0:x"]')
  await expect(range).toBeDisabled()
  for (let i = 0; i < 7; i++) await step.click()
  await run.click()
  await expect(step).toHaveAttribute('data-step', '8')
  const box = (await range.boundingBox())!
  const move = (fraction: number) => page.mouse.move(box.x + box.width * fraction, box.y + box.height / 2)
  await move(0.75)
  await page.mouse.down()
  await expect(run).toBeVisible()
  await move(0.25)
  await move(0.5)
  await expect(range).toHaveAttribute('aria-valuetext', 'Step 4 of 8')
  await expect(step).toHaveAttribute('data-step', '8')
  await expect(x).toContainText('7')
  await page.mouse.up()
  await expect(step).toHaveAttribute('data-step', '4')
  await expect(x).toContainText('3')
  await move(0.8)
  await page.mouse.down()
  await page.keyboard.press('Escape')
  await move(0.25)
  await page.mouse.up()
  await expect(range).toHaveValue('4')
  await expect(step).toHaveAttribute('data-step', '4')
  await range.press('ArrowRight')
  await expect(x).toContainText('4')
  await step.click()
  await expect(range).toHaveAttribute('aria-valuetext', 'Step 6 of 8')
  await range.press('End')
  await expect(x).toContainText('7')
  await step.click()
  await expect(range).toHaveAttribute('aria-valuetext', 'Step 9 of 9')
})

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
  await timeline(page).press('Home')
  await expect(error).toHaveCount(0)
  await expect(page.getByTestId('terminal-panel')).toHaveCount(0)
  await timeline(page).press('End')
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

test('Step Back restores an argument write and removes its output before a failed constructor call', async ({ page }) => {
  const step = await openProgram(page, 'javascript', `class Node {}
let count = 0;
const item = { \\u0076alue: 1_000 };
{
  function Node() {}
  new (Node)(console.log(item.value, ++count), missing);
}`)
  const error = page.getByRole('alert').filter({ hasText: 'missing is not defined' })
  const count = page.locator('[data-token-key="f0/f0:count"]')
  const terminal = page.getByTestId('terminal-panel')
  const checkFailure = async () => {
    await expect(error).toBeVisible()
    await expect(page.locator('.monaco-editor .view-lines .execution-error')).toHaveText('missing')
    await expect(terminal).toContainText('1000 1')
    await expect(count).toContainText('1')
  }
  await page.getByTestId('btn-run').click()
  await checkFailure()
  await page.getByTestId('btn-step-back').click()
  await expect(error).toHaveCount(0)
  await expect(terminal).toHaveCount(0)
  await expect(count).toContainText('0')
  await step.click()
  await checkFailure()
})

test('Step Back pauses a run and follows the current program across edits and language switches', async ({ page }) => {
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
  await expect(timeline(page)).toBeDisabled()
  await step.click()
  await expect(back).toBeEnabled()
  await page.getByTestId('template-picker').click()
  await page.getByRole('menuitem', { name: 'scope-layers', exact: true }).click()
  await expect(back).toBeDisabled()
  await expect(timeline(page)).toHaveAttribute('max', '0')
  await step.click()
  await expect(back).toBeEnabled()
  for (const language of ['cpp', 'mips', 'javascript']) {
    await page.getByRole('combobox', { name: 'Programming language' }).selectOption(language)
    await expect(step).toHaveAttribute('data-ready', 'true')
    await expect(back).toBeDisabled()
    await expect(timeline(page)).toBeDisabled()
    await step.click()
    await expect(back).toBeEnabled()
    await back.click()
    await expect(back).toBeDisabled()
    await expect(step).toHaveAttribute('data-step', '0')
    await expect(timeline(page)).toHaveAttribute('aria-valuetext', 'Step 0 of 1')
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
  await page.getByTestId('btn-step-back').click()
  await expect(span).toHaveCount(0)
  await expect(page.getByRole('alert').filter({ hasText: /null/i })).toHaveCount(0)
  await expect(page.locator('.monaco-editor .operand-write')).toHaveText('p')
  await step.click()
  await expect(span.first()).toBeInViewport()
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

test('C++ Step Back restores a deleted node, its aliases, and the prior write before resuming to a breakpoint', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('sim-speed', '50'))
  const step = await openProgram(page, 'cpp', `struct Node { int value; Node *next; };

int main() {
  Node *head = new Node;
  head->value = 41;
  Node *alias = head;
  alias->value++;
  delete head;
  breakpoint();
  return 0;
}`)
  const back = page.getByTestId('btn-step-back')
  const run = page.getByTestId('btn-run')
  const node = page.locator('[data-testid^="heap-cell-"]')
  const graph = page.locator('[data-testid^="ds-item-"]')
  await run.click()
  await expect(step).toHaveAttribute('data-step', '6')
  await expect(run).toBeVisible()
  await expect(node).toHaveCount(0)
  await expect(graph).toHaveCount(2)
  const range = timeline(page)
  await range.click()
  await expect(step).toHaveAttribute('data-step', '3')
  await expect(node).toContainText('41')
  await range.press('End')
  await expect(step).toHaveAttribute('data-step', '6')
  await expect(node).toHaveCount(0)
  await back.click()
  await back.click()
  await expect(node).toContainText('42')
  await expect(graph).toHaveCount(3)
  await expect(page.locator('.monaco-editor .operand-read.operand-write')).toHaveText('value')
  await back.click()
  await expect(node).toContainText('41')
  await expect(page.locator('.monaco-editor .operand-read')).toHaveText(['head'])
  await run.click()
  await expect(step).toHaveAttribute('data-step', '6')
  await expect(run).toBeVisible()
  await expect(node).toHaveCount(0)
  await expect(graph).toHaveCount(2)
})

test('MIPS treats startup and return as foreign code even in a long source file', async ({ page }) => {
  const lines = [
    '.text',
    '.globl main',
    'helper: nop',
    'main: li $t0, 123456',
    'jr $ra',
    'nop',
    ...Array.from({ length: 200 }).fill('# a comment'),
  ]
  // The return address in exceptions.s also has a nop on line 189.
  lines[189 - 1] = 'nop'
  const step = await openProgram(page, 'mips', lines.join('\n'))
  const handler = page.locator('.foreign-code-zone-header')
  const current = page.getByTestId('disassembly-view').locator('[data-current="true"]')
  await step.click()
  await expect(handler).toContainText('startup trap handler')
  for (let i = 0; i < 5; i++) await step.click()
  await expect(current).toContainText('li $t0, 123456')
  await expect(handler).toHaveCount(0)
  await expect(page.getByText(/^PC=0x[0-9a-f]+ · L4$/)).toBeVisible()
  for (let i = 0; i < 3; i++) await step.click()
  await expect(handler).toContainText('startup trap handler')
  await page.getByTestId('btn-step-back').click()
  await expect(current).toContainText('jr $ra')
  await expect(handler).toHaveCount(0)
  await step.click()
  await expect(handler).toContainText('startup trap handler')
  await expect(page.getByText(/· L189$/)).toHaveCount(0)
})

test('MIPS Step Back keeps expanded instructions in the editor', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('sim-speed', '50'))
  const step = await openProgram(page, 'mips', `.text
.globl main
main:
  li $t0, 123456
  li $v0, 10
  syscall`)
  const current = page.getByTestId('disassembly-view').locator('[data-current="true"]')
  const back = page.getByTestId('btn-step-back')
  const handler = page.locator('.foreign-code-zone-header')
  const run = page.getByTestId('btn-run')
  await run.click()
  await expect(run).toBeVisible()
  for (let i = 0; i < 3; i++) await back.click()
  await expect(current).toContainText('ori $8, $1')
  await expect(handler).toHaveCount(0)
  await expect(page.getByText(/^PC=0x[0-9a-f]+ · L4$/)).toBeVisible()
  await back.click()
  await expect(current).toContainText('li $t0, 123456')
  await step.click()
  await expect(current).toContainText('ori $8, $1')
  await expect(handler).toHaveCount(0)
  await expect(page.getByText(/^PC=0x[0-9a-f]+ · L4$/)).toBeVisible()
  await step.click()
  await expect(page.getByTestId('register-row-$t0')).toContainText('123456')
})

test('MIPS Step Back restores memory, registers, disassembly, stack visibility and output through exit', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('sim-speed', '50'))
  const step = await openProgram(page, 'mips', `.data
result: .word 0
.text
.globl main
main:
  la $s0, result
  li $t0, 42
  addiu $sp, $sp, -4
  sw $t0, 0($sp)
  sw $t0, 0($s0)
  move $a0, $t0
  li $v0, 1
  syscall
  addiu $sp, $sp, 4
  li $v0, 10
  syscall`)
  const back = page.getByTestId('btn-step-back')
  const run = page.getByTestId('btn-run')
  const data = page.locator('[data-loc="10010000"]')
  const current = page.getByTestId('disassembly-view').locator('[data-current="true"]')
  const stack = page.getByTestId('close-stack')
  const output = page.getByRole('region', { name: 'Terminal' })
  await run.click()
  await expect(run).toBeVisible()
  await expect(output).toHaveJSProperty('textContent', '42')
  await expect(data).toHaveText('2a')
  const finalPosition = await step.getAttribute('data-step')
  // Exit flushes the line, but only undoing print_int removes the value.
  await back.click()
  await expect(output).toHaveJSProperty('textContent', '42')
  await expect(current).toContainText('syscall')
  for (let i = 0; i < 2; i++) await back.click()
  await expect(output).toHaveJSProperty('textContent', '42')
  await back.click()
  await expect(output).toHaveCount(0)
  await expect(current).toContainText('syscall')
  await step.click()
  await expect(output).toHaveJSProperty('textContent', '42')
  for (let i = 0; i < 3; i++) await step.click()
  await expect(step).toHaveAttribute('data-step', finalPosition!)
  await expect(output).toHaveJSProperty('textContent', '42')
  await timeline(page).press('Home')
  await expect(output).toHaveCount(0)
  await expect(data).toHaveText('00')
  await expect(page.locator('.foreign-code-zone-header')).toContainText('startup trap handler')
  await timeline(page).press('End')
  await expect(output).toHaveJSProperty('textContent', '42')
  await expect(data).toHaveText('2a')
  for (let i = 0; i < 7; i++) await back.click()
  await expect(data).toHaveText('00')
  await expect(stack).toBeVisible()
  await expect(current).toContainText('sw $t0, 0($s0)')
  await expect(page.getByTestId('register-row-$t0')).toHaveAttribute('data-access', 'read')
  await step.click()
  await expect(data).toHaveText('2a')
  for (let i = 0; i < 3; i++) await back.click()
  await expect(stack).toHaveCount(0)
  await expect(page.getByTestId('register-row-$t0')).toHaveAttribute('data-access', 'write')
  await expect(page.getByTestId('register-row-$t0')).toContainText('42')
  await back.click()
  await expect(page.getByTestId('register-row-$t0')).toContainText('0x00000000')
  await back.click()
  await back.click()
  await expect(page.locator('.foreign-code-zone-header')).toContainText('startup trap handler')
  await step.click()
  await expect(page.locator('.foreign-code-zone-header')).toHaveCount(0)
  await run.click()
  await expect(step).toHaveAttribute('data-step', finalPosition!)
  await expect(output).toHaveJSProperty('textContent', '42')
  await expect(run).toBeVisible()
  await page.getByTestId('btn-reset').click()
  await expect(back).toBeDisabled()
  await expect(timeline(page)).toBeDisabled()
  await expect(timeline(page)).toHaveAttribute('max', '0')
  await expect(output).toHaveCount(0)
  await expect(data).toHaveText('00')
})

test('MIPS keeps absolute step numbers as the timeline drops old instructions', async ({ page }) => {
  const step = await openProgram(page, 'mips', `.data
value: .word 0
.text
.globl main
main:
  la $s0, value
  li $t0, 0
loop:
  addiu $t0, $t0, 1
  sw $t0, 0($s0)
  j loop`)
  const range = timeline(page)
  const register = page.getByTestId('register-row-$t0')
  const data = page.locator('[data-loc="10010000"]')
  const snapshot = () => Promise.all([register.textContent(), data.textContent()])
  // Batch clicks to exercise the full retention window without waiting for a frame per step.
  const advance = (count: number) => step.evaluate((button, n) => {
    for (let i = 0; i < n; i++) (button as HTMLButtonElement).click()
  }, count)
  await advance(104)
  await expect(step).toHaveAttribute('data-step', '104')
  const first = await snapshot()
  await advance(4096)
  await expect(range).toHaveAttribute('min', '104')
  await expect(range).toHaveAttribute('max', '4200')
  const last = await snapshot()
  expect(last).not.toEqual(first)
  await range.press('Home')
  await expect(step).toHaveAttribute('data-step', '104')
  await expect(page.getByTestId('btn-step-back')).toBeDisabled()
  expect(await snapshot()).toEqual(first)
  await range.press('End')
  await expect(step).toHaveAttribute('data-step', '4200')
  expect(await snapshot()).toEqual(last)
  await step.click()
  await expect(range).toHaveAttribute('min', '105')
  await expect(range).toHaveValue('4201')
})
