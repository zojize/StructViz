import { expect, test } from '@playwright/test'
import { sharedProgramUrl } from '../../src/language-support/sharedProgram'

test('MIPS replays a character read once and starts a fresh terminal on reset', async ({ page, baseURL }) => {
  const code = `.text
.globl main
main:
  li $v0, 12
  syscall
  move $a0, $v0
  li $v0, 11
  syscall
  li $v0, 10
  syscall`
  const answers = ['A', 'B']
  let prompts = 0
  page.on('dialog', dialog => dialog.accept(answers[prompts++]))
  await page.addInitScript(() => localStorage.setItem('sim-speed', '50'))
  await page.goto(sharedProgramUrl(baseURL!, code, 'mips'))
  const step = page.getByTestId('btn-step')
  await expect(step).toHaveAttribute('data-ready', 'true', { timeout: 20_000 })

  // Advance past startup to read_char, then replay the recorded input.
  for (let i = 0; i < 20; i++) {
    await step.click()
    if (prompts)
      break
  }
  expect(prompts).toBe(1)
  await page.getByTestId('btn-step-back').click()
  await step.click()
  expect(prompts).toBe(1)

  // Execute move, li and print_char. Reset before exit flushes the line.
  for (let i = 0; i < 3; i++)
    await step.click()
  const terminal = page.getByRole('region', { name: 'Terminal' })
  await expect(terminal).toHaveJSProperty('textContent', 'A')
  await page.getByTestId('btn-reset').click()
  await expect(step).toHaveAttribute('data-step', '0')
  const run = page.getByTestId('btn-run')
  await run.click()
  await expect(run).toBeVisible()
  await expect(terminal).toHaveJSProperty('textContent', 'B')
  expect(prompts).toBe(2)
})

test('MIPS preserves printed whitespace without adding a newline when exiting or replaying', async ({ page, baseURL }) => {
  const code = String.raw`.data
message: .asciiz " items\n\n   \nFooter"
.text
.globl main
main:
  li $a0, 2
  li $v0, 1
  syscall
  la $a0, message
  li $v0, 4
  syscall
  li $a0, 10
  li $v0, 11
  syscall
  li $a0, 65
  syscall
  li $v0, 17
  syscall`
  await page.addInitScript(() => localStorage.setItem('sim-speed', '50'))
  await page.goto(sharedProgramUrl(baseURL!, code, 'mips'))
  const step = page.getByTestId('btn-step')
  const back = page.getByTestId('btn-step-back')
  const run = page.getByTestId('btn-run')
  const terminal = page.getByRole('region', { name: 'Terminal' })
  const lines = '2 items\n\n   \nFooter'
  await expect(step).toHaveAttribute('data-ready', 'true', { timeout: 20_000 })
  await run.click()
  await expect(run).toBeVisible()
  await expect(terminal).toHaveJSProperty('textContent', `${lines}\nA`)

  await back.click() // Undo exit.
  await expect(terminal).toHaveJSProperty('textContent', `${lines}\nA`)
  await back.click()
  await back.click() // Undo printing A.
  await expect(terminal).toHaveJSProperty('textContent', `${lines}\n`)
  await back.click()
  await back.click() // Undo the explicit newline.
  await expect(terminal).toHaveJSProperty('textContent', lines)
  await run.click()
  await expect(run).toBeVisible()
  await expect(terminal).toHaveJSProperty('textContent', `${lines}\nA`)
})
