# C++

`index.ts` exports the language definition and creates its session. `runtime/`
contains the teaching-subset interpreter, memory allocator, evaluator and layout
logic. `adapter.ts` translates execution and byte differences into contract v3;
`values.ts` translates allocations into the common value model. `source.ts` and
`statementTargets.ts` own C++ syntax and paused-statement inspection.

Capabilities: values, memory (switchable endianness), symbols, source ranges and
statement targets. Struct annotations become per-value display/edge hints.
Address zero is reserved by this runtime, not by the shared UI.

`templates/` owns example programs, picker categories and selection defaults.
`assets/grammar.wasm` is the Tree-sitter C++ grammar. Rebuild with
`bun run build:tree-sitter-cpp`. `tests/` contains runtime, adapter, value and source
tests; run `bun run test -- run src/languages/cpp/tests`.

This is a C++ subset, not a native compiler. Existing supported syntax and runtime
semantics are unchanged. `devSnapshot.ts` owns the browser regression snapshot.
