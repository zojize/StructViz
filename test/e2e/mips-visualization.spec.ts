import { expect, test } from '@playwright/test'

// MIPS end-to-end smoke test. Loads the bundled sum-1-to-10 template via the
// language switcher, clicks Run to play it through, and asserts the final
// register state in the RegisterPanel. The C++ __viz snapshot hook isn't
// applicable here (different interpreter, different state shape), so we
// verify via the rendered DOM instead.

test('MIPS sum 1..10 produces $a0 = 55 after running', async ({ page }) => {
  // Pre-seed localStorage so the page boots straight into MIPS mode at
  // fastest simulation speed. useLocalStorage treats strings as raw — no
  // JSON.stringify. Wipe `code` so the MIPS template loads fresh from the
  // language watcher.
  await page.addInitScript(() => {
    localStorage.setItem('selected-language', 'mips')
    localStorage.setItem('sim-speed', '50')
    localStorage.removeItem('code')
  })
  await page.goto('/')

  // Wait for the register panel to render — confirms the page detected
  // language='mips' and mounted the RegisterPanel.
  await expect(page.locator('.register-panel')).toBeVisible({ timeout: 10_000 })

  // Click Run to play the program at fastest speed. The play interval will
  // call step() repeatedly until syscall 10 sets context.halted, at which
  // point runStep calls pause().
  await page.click('[data-testid="btn-run"]')

  // The program writes 55 into $a0 (via `move $a0, $t1`) just before the
  // print/exit syscalls. Poll the $a0 row's Dec column until it shows 55.
  const a0DecCell = page
    .locator('.register-panel tbody tr')
    .filter({ hasText: '$a0' })
    .locator('td')
    .last()
  await expect(a0DecCell).toHaveText('55', { timeout: 30_000 })
})
