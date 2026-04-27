import { expect, test } from '@playwright/test'

// Per-template integration tests for MIPS, parallel to templates.spec.ts.
// Each template runs at fastest speed and asserts the final $a0 register
// value plus halted state. The C++ __viz snapshot system isn't applicable
// (different interpreter, different state shape), so we assert directly
// against the rendered RegisterPanel DOM.

interface MipsTemplateExpectation {
  /** Expected final value of $a0 (decimal, after `move $a0, ...; syscall 1; syscall 10`). */
  finalA0: string
}

const expectations: Record<string, MipsTemplateExpectation> = {
  'sum-1-to-n': { finalA0: '55' },
  'array-sum': { finalA0: '150' },
}

for (const [template, { finalA0 }] of Object.entries(expectations)) {
  test(`${template}: runs to halt and produces $a0 = ${finalA0}`, async ({ page }) => {
    // Pre-seed localStorage so the page boots straight into MIPS mode at
    // fastest simulation speed with the chosen template selected.
    await page.addInitScript((args) => {
      localStorage.setItem('selected-language', 'mips')
      localStorage.setItem('selected-mips-template', args.tpl)
      localStorage.setItem('sim-speed', '50')
      localStorage.removeItem('code')
    }, { tpl: template })
    await page.goto('/')

    // Wait for the register panel to render — confirms language='mips' and
    // RegisterPanel is mounted.
    await expect(page.locator('.register-panel')).toBeVisible({ timeout: 10_000 })

    // Click Run; the play interval will step until syscall 10 sets halted.
    await page.click('[data-testid="btn-run"]')

    // The final $a0 row in the RegisterPanel's Dec column should match.
    // generous timeout — array-sum has many steps at sim-speed=50.
    const a0DecCell = page
      .locator('.register-panel tbody tr')
      .filter({ hasText: '$a0' })
      .locator('td')
      .last()
    await expect(a0DecCell).toHaveText(finalA0, { timeout: 60_000 })

    // Also verify the halted badge appears (program reached syscall 10).
    await expect(page.locator('.register-panel').getByText('halted')).toBeVisible()
  })
}
