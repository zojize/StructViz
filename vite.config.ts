import type { Plugin } from 'vite'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import Vue from '@vitejs/plugin-vue'
import UnoCSS from 'unocss/vite'
import VueMacros from 'unplugin-vue-macros/vite'
import { defineConfig } from 'vite'

/**
 * JsSpim ships pre-built `wasm.js` + `wasm.wasm` + `wasm.data` in
 * vendor/jsspim (git submodule). Emscripten's loader expects them at a
 * stable relative URL so its runtime can locate the binary alongside the
 * loader script. This plugin serves them at /jsspim/* in dev and emits
 * them as build assets.
 */
function jsSpimAssetsPlugin(): Plugin {
  const sourceDir = path.resolve(__dirname, 'vendor/jsspim')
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

export default defineConfig({
  base: process.env.NETLIFY ? '/' : '/StructViz/',
  resolve: {
    alias: {
      '~/': `${path.resolve(__dirname, 'src')}/`,
      '@/': `${path.resolve(__dirname)}/`,
    },
  },
  plugins: [
    VueMacros({
      defineOptions: false,
      defineModels: false,
      plugins: {
        vue: Vue({
          script: {
            propsDestructure: true,
            defineModel: true,
          },
        }),
      },
    }),

    // https://github.com/antfu/unocss
    // see uno.config.ts for config
    UnoCSS(),

    jsSpimAssetsPlugin(),
  ],
})
