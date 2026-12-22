# C++

`index.ts` exports the language definition and creates its session. `runtime/`
contains the teaching-subset interpreter, memory allocator, evaluator and layout
logic. `adapter.ts` publishes observed reads, stores and byte differences.
`values.ts` translates allocations into the common value model. `source.ts`
maps evaluated operands to source spans and the first byte of each target
cell. The runtime saves caller operands while executing a callee.

The interpreter exposes memory with switchable endianness, typed values,
symbols and source inspection. Struct annotations supply layout and edge hints.
Address zero is reserved by this runtime, not by the shared UI.

`templates/` owns example programs, picker categories and selection defaults.
`assets/grammar.wasm` is the Tree-sitter C++ grammar. Rebuild with
`bun run build:tree-sitter-cpp`. `tests/` contains runtime, adapter, value and source
tests; run `bun run test -- run src/languages/cpp/tests`.

The interpreter implements a teaching subset of C++.
`devSnapshot.ts` supplies browser regression snapshots.
