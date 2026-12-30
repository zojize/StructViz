import type { Locator, Page } from '@playwright/test'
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

  // The last word is bottom-clamped. Narrowing back to one word per row
  // should still reveal the allocation, even after a wider layout.
  const previousRow = page.getByText('0x1001fffc', { exact: true })
  const word = page.locator('[data-loc="10020000"]').getByText('2a', { exact: true })
  await expect(previousRow).toBeInViewport()
  await page.setViewportSize({ width: 3600, height: 900 })
  await expect(previousRow).toHaveCount(0)
  await expect(word).toBeInViewport({ ratio: 1 })
  await page.setViewportSize({ width: 1860, height: 900 })
  await expect(previousRow).toBeInViewport()
  await expect(word).toBeInViewport({ ratio: 1 })
})

async function openDataRegion(page: Page, baseURL: string) {
  const code = `.data
  .space 8192
first: .word 42
  .space 1020
last: .word 99
.text
.globl main
main:
  addiu $sp, $sp, -8
  la $s0, first
  la $s1, last
  li $v0, 10
  syscall`
  await page.addInitScript(() => localStorage.setItem('sim-speed', '50'))
  await page.goto(sharedProgramUrl(baseURL, code, 'mips'))
  await expect(page.getByTestId('btn-step')).toHaveAttribute('data-ready', 'true')
  await page.getByTestId('btn-run').click()
  await expect(page.getByTestId('register-row-$s1')).toContainText('0x10012400')
  await expect(page.getByTestId('close-stack')).toBeVisible()
  await page.getByTestId('region-jump').selectOption('data-auto-0')
}

test('MIPS keeps the first data word in view as the new pane settles', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 1860, height: 900 })
  await openDataRegion(page, baseURL!)
  // The settled column fits one word per row. Check the following row as well
  // so a transient wider layout cannot pass while the pane is opening.
  await expect(page.getByText('0x10012004', { exact: true })).toBeInViewport()
  const first = page.locator('[data-loc="10012000"]')
  await expect(first).toHaveText('2a')
  await expect(first).toBeInViewport({ ratio: 1 })
})

test('MIPS follows register addresses in a data pane inserted beside the stack', async ({ page, baseURL }) => {
  await openDataRegion(page, baseURL!)
  const first = page.locator('[data-loc="10012000"]')
  const last = page.locator('[data-loc="10012400"]')
  await expect(first).toBeInViewport()
  await page.getByTestId('register-row-$s1').getByText('$s1', { exact: true }).click()
  await expect(last).toHaveText('63')
  await expect(last).toBeInViewport({ ratio: 1 })
  await page.getByTestId('register-row-$s0').getByRole('button').click()
  await expect(first).toBeInViewport({ ratio: 1 })
  await page.getByTestId('close-data-auto-0').click()
  await page.getByTestId('register-row-$s1').getByRole('button').click()
  await expect(last).toBeInViewport({ ratio: 1 })
  await page.getByTestId('register-row-$s0').hover()
  await expect(first).toBeInViewport({ ratio: 1 })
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

test('MIPS arrows start at the hovered or focused register when several hold the same address', async ({ page, baseURL }) => {
  const code = `.data
value: .word 42
.text
.globl main
main:
  la $a0, value
  move $s0, $a0
  move $s1, $a0
  li $v0, 10
  syscall`
  await page.addInitScript(() => localStorage.setItem('sim-speed', '50'))
  await page.goto(sharedProgramUrl(baseURL!, code, 'mips'))
  await expect(page.getByTestId('btn-step')).toHaveAttribute('data-ready', 'true', { timeout: 20_000 })
  await page.getByTestId('btn-run').click()
  const register = (name: string) => page.getByTestId(`register-row-${name}`).getByRole('button')
  const first = register('$s0')
  const second = register('$s1')
  const byte = page.locator('[data-loc="10010000"]')
  const arrow = page.locator('path[marker-end="url(#arrow-head-primary)"]')
  await expect(second).toHaveText('0x10010000')
  await expect(page.getByTestId('btn-run')).toBeVisible()
  await expect(byte).toHaveText('2a')

  async function expectArrowFrom(button: Locator) {
    await expect(arrow).toHaveCount(1)
    await expect.poll(async () => {
      const from = (await button.boundingBox())!
      const to = (await byte.boundingBox())!
      const [tail, head] = await arrow.evaluate((path: SVGPathElement) =>
        [0, path.getTotalLength()].map((distance) => {
          const point = path.getPointAtLength(distance).matrixTransform(path.getScreenCTM()!)
          return { x: point.x, y: point.y }
        }))
      return Math.max(
        Math.abs(tail.x - from.x),
        Math.abs(tail.y - (from.y + from.height / 2)),
        Math.abs(head.x - (to.x + to.width / 2)),
        Math.abs(head.y - (to.y + to.height / 2)),
      )
    }).toBeLessThan(2)
  }

  await first.hover()
  await expect(register('$a0')).not.toBeInViewport()
  await expectArrowFrom(first)
  await second.hover()
  await expectArrowFrom(second)
  await page.mouse.move(0, 0)
  await expect(arrow).toHaveCount(0)
  await first.focus()
  await expectArrowFrom(first)
  await first.press('Tab')
  await expect(second).toBeFocused()
  await expectArrowFrom(second)
  await page.locator('[data-overlay-clip-region]').evaluate(el => el.scrollTop = el.scrollHeight)
  await expect(byte).not.toBeInViewport()
  await first.focus()
  await expect(byte).toBeInViewport()
  await expectArrowFrom(first)
  await first.blur()
  await expect(arrow).toHaveCount(0)
})
