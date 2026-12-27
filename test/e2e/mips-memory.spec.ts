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
