import type { Plugin } from 'vite'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * JsSpim ships pre-built `wasm.js` + `wasm.wasm` + `wasm.data` in
 * vendor/jsspim (git submodule). Emscripten's loader expects them at a
 * stable relative URL so its runtime can locate the binary alongside the
 * loader script. This plugin serves them at /jsspim/* in dev and emits
 * them as build assets.
 */
export function jsSpimAssetsPlugin(): Plugin {
  const sourceDir = fileURLToPath(new URL('../../../../vendor/jsspim', import.meta.url))
  const files = ['wasm.js', 'wasm.wasm', 'wasm.data']
  const mime: Record<string, string> = {
    '.js': 'application/javascript',
    '.wasm': 'application/wasm',
    '.data': 'application/octet-stream',
  }
  return {
    name: 'jsspim-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url ?? ''
        const m = url.match(/\/jsspim\/(wasm\.(?:js|wasm|data))(?:\?.*)?$/)
        if (!m || !files.includes(m[1]))
          return next()
        const filepath = path.join(sourceDir, m[1])
        if (!fs.existsSync(filepath))
          return next()
        res.setHeader('Content-Type', mime[path.extname(m[1])] ?? 'application/octet-stream')
        fs.createReadStream(filepath).pipe(res)
      })
    },
    generateBundle() {
      for (const f of files) {
        this.emitFile({
          type: 'asset',
          fileName: `jsspim/${f}`,
          source: fs.readFileSync(path.join(sourceDir, f)),
        })
      }
    },
  }
}
