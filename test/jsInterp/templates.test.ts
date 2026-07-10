// Smoke test: every checked-in JavaScript template runs to completion under the
// teaching-subset interpreter with no error and halts cleanly. Guards the
// templates against interpreter drift (a construct silently leaving the subset)
// and backs the T7 requirement that each template "ends halted cleanly".
import type { Parser } from 'web-tree-sitter'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'
import { getJsParser, run } from './harness'

const templatesDir = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  'src',
  'templates',
  'javascript',
)
const templates = readdirSync(templatesDir)
  .filter(f => f.endsWith('.js'))
  .sort()

let parser: Parser
beforeAll(async () => {
  parser = await getJsParser()
})

describe('javascript templates run to completion cleanly', () => {
  for (const file of templates) {
    it(`${file} halts with no error`, () => {
      const src = readFileSync(join(templatesDir, file), 'utf8')
      const result = run(parser, src)
      expect(result.error).toBeNull()
      expect(result.context.halted).toBe(true)
    })
  }

  it('the non-blank templates each print something', () => {
    for (const file of templates.filter(f => f !== 'blank.js')) {
      const src = readFileSync(join(templatesDir, file), 'utf8')
      expect(run(parser, src).stdout.length, file).toBeGreaterThan(0)
    }
  })
})
