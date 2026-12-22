# MIPS

`index.ts` exports the definition. `adapter.ts` owns JsSpim loading, assembly,
instruction stepping, source/disassembly maps, register and byte views, and
runtime output. `helpers.ts` holds simulator translation helpers. `source.ts`
produces source ranges and labels for foreign code; `editor.ts` registers syntax
highlighting. `templates/` owns assembly examples and their catalog.

Capabilities: memory, registers, disassembly and source inspection. There is no
typed values lens or symbol lookup. Last-step byte/register differences are
reported as changes (not a complete list of stores). Paused-statement targets
currently return empty arrays.

The upstream compiled simulator stays in the `vendor/jsspim` git submodule.
`assets/build.ts` serves/copies its wasm.js, wasm.wasm and wasm.data under the
existing jsspim asset URL; root Vite configuration installs that plugin. The
simulator is shared, so disposed sessions invalidate pending work and new sessions
assemble before stepping. Run `bun run test -- run src/languages/mips/tests` and
`bun run test:e2e` for full simulator execution. `devSnapshot.ts` owns the browser
golden format.
