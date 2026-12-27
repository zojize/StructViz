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
  await expect(page.getByRole('region', { name: 'Terminal' })).toHaveText('A')
  await page.getByTestId('btn-reset').click()
  await expect(step).toHaveAttribute('data-step', '0')
  await page.getByTestId('btn-run').click()
  await expect(page.getByRole('region', { name: 'Terminal' })).toHaveText('B')
  expect(prompts).toBe(2)
})
