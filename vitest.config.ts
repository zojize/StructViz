import path from 'node:path'
import Vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [Vue()],
  // Mirror vite.config.ts's aliases so tests can import source the same way
  // the app does (`~/composables/...`). vitest.config.ts is a separate file
  // from vite.config.ts and is NOT merged with it, so this must be kept in
  // sync by hand.
  resolve: {
    alias: {
      '~/': `${path.resolve(__dirname, 'src')}/`,
      '@/': `${path.resolve(__dirname)}/`,
    },
  },
  test: {
    environment: 'jsdom',
    exclude: ['test/basic.test.ts', 'test/e2e/**', 'node_modules/**'],
    coverage: {
      provider: 'v8',
      include: ['src/languages/*/runtime/**'],
      exclude: ['src/languages/*/runtime/index.ts'],
      reporter: ['text', 'text-summary'],
    },
  },
})
