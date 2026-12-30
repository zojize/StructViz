import { expect, test } from '@playwright/test'
import { sharedProgramUrl } from '../../src/language-support/sharedProgram'

test('MIPS exposes the four allocated bytes without unrelated data regions', async ({ page, baseURL }) => {
  const code = `.text
.globl main
main:
  addiu $sp, $sp, -8
  li $t0, 42
  sw $t0, 0($sp)
  li $a0, 4
  li $v0, 9
  syscall
  sw $t0, 0($v0)
  lw $a0, 0($v0)
  li $v0, 1
  syscall
  li $v0, 10
  syscall`
  await page.addInitScript(() => localStorage.setItem('sim-speed', '50'))
  await page.goto(sharedProgramUrl(baseURL!, code, 'mips'))
  await expect(page.getByTestId('btn-step')).toHaveAttribute('data-ready', 'true')
  await page.getByTestId('btn-run').click()
  await expect(page.getByTestId('terminal-panel')).toContainText('42')
  const jump = page.getByTestId('region-jump')
  await expect(jump.locator('option[value^="data-auto-"]')).toHaveCount(1)
  await jump.selectOption('data-auto-0')
  await expect(page.locator('[data-loc="10020000"]')).toHaveText('2a')
  await expect(page.locator('[data-loc="10020003"]')).toHaveText('00')
  await expect(page.locator('[data-loc="10020004"]')).toHaveCount(0)
})

test('MIPS registers can jump to a zero-filled allocation across timeline seeks', async ({ page, baseURL }) => {
  const code = `.text
.globl main
main:
  li $a0, 4
  li $v0, 9
  syscall
  move $s0, $v0
  sw $zero, 0($s0)
  li $v0, 10
  syscall`
  await page.addInitScript(() => localStorage.setItem('sim-speed', '50'))
  await page.goto(sharedProgramUrl(baseURL!, code, 'mips'))
  await expect(page.getByTestId('btn-step')).toHaveAttribute('data-ready', 'true', { timeout: 20_000 })
  const run = page.getByTestId('btn-run')
  await run.click()
  const pointer = page.getByTestId('register-row-$s0').getByText('0x10020000', { exact: true })
  await expect(pointer).toBeVisible()
  await expect(run).toBeVisible()
  await expect(page.getByTestId('region-jump').locator('option[value^="data-auto-"]')).toHaveCount(1)
  await pointer.click()
  const firstByte = page.locator('[data-loc="10020000"]')
  await expect(firstByte).toHaveText('00')
  await expect(page.locator('[data-loc="10020003"]')).toHaveText('00')
  await expect(page.locator('[data-loc="10020004"]')).toHaveCount(0)

  const timeline = page.getByRole('slider', { name: 'Execution timeline' })
  await timeline.press('Home')
  await expect(firstByte).toHaveCount(0)
  await timeline.press('End')
  await expect(firstByte).toHaveText('00')
})
