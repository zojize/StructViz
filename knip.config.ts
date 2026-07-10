import type { KnipConfig } from 'knip'

const config: KnipConfig = {
  vue: {
    entry: ['src/**/*.vue'],
  },
  // vendor/jsspim is a git submodule of pre-built JsSpim assets — its JS
  // files are loaded at runtime by the Emscripten loader (or unused fixtures
  // shipping alongside it), not directly by our app. Don't audit them.
  ignore: ['vendor/**'],
  entry: [
    'src/composables/dark.ts', // side-effect: Monaco theme registration
    'src/composables/interpreter/index.ts', // public API for interpreter
    'src/composables/interpreter/declarations.ts', // used by evaluate.ts
    'src/composables/interpreter/types.ts', // exports used by interpreter modules
    'src/composables/adapters/jsspim-helpers.ts', // helpers surface grown across tasks; not all exports consumed yet
  ],
  // Exported types/interfaces referenced only in their defining file are part
  // of the module's public type surface, not dead code (knip >=6.25 reports them).
  ignoreExportsUsedInFile: {
    interface: true,
    type: true,
  },
  ignoreDependencies: [
    // UnoCSS icon sets used via presetIcons
    '@iconify-json/*',
    '@iconify/utils',
    // UnoCSS eslint integration used in eslint.config.js
    '@unocss/eslint-config',
    // Vue macros volar types for IDE
    '@vue-macros/volar',
    // Used in build script
    'tree-sitter-cpp',
    'tree-sitter-javascript',
    // Virtual module from UnoCSS
    'uno.css',
  ],
}

export default config
