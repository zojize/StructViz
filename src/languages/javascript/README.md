# JavaScript

`index.ts` exports the definition and constructs the session. `runtime/` owns the
teaching-subset evaluator, environments, heap and tracing collector. `adapter.ts`
translates runtime events/state; `values.ts` produces addressless values and
reference edges. `source.ts` returns editor ranges without exporting syntax nodes.

Capabilities: values, lexical scope groups, an explicit scope stack and source
ranges. `scopeStack()` reports the shared global environment separately from the
module's entered blocks and each live call's parameter/body and nested blocks.
Frames and layers have stable opaque keys; arrays carry their nesting order, so
shared views do not decode JavaScript location strings. Empty live blocks remain
present, and active frame/scope keys clear on reset, completion, error or editing.
The default **Scope layers** view draws each live call as a separate group of
rounded rectangles, with shared global values at the center and nested scopes
outside. It uses the existing object cards and measured layouts for arbitrary
programs. Drag values to arrange them, hover or pin bindings/fields to trace
references and highlight the real editor, and use All calls / Active call to fit
the canvas. A repeated object ID is the same object in another call's projection;
placement does not imply ownership. Aliases, cycles, returned objects and runtime
temporaries retain their identities. Source edits/reset discard the previous store.

The **Inspector** switch preserves the scope table, object list and object graph.
The `scope-layers` template demonstrates module blocks, nested calls, shadowing,
shared mutation, and an object escaping its block.
The existing graph supports dragging, pan, zoom, cycles and shared targets; dragged
positions persist across steps until reset or Auto-layout. Plain objects render as
key/value mappings; class instances render as named attribute cards.

Objects use stable identities across aliases, mutation and rebinding. Block scopes
and recursive calls have distinct binding identities; scope exit and collection
remove stale inspection targets. Source occurrences resolve lexical declarations,
so shadowed names do not highlight each other.

Objects use opaque Loc keys, `size: 0`,
and `address: null`. There is no byte memory, register file, disassembly or numeric
symbol lookup. Completed-step field writes and reference reads are available;
paused-statement target inspection currently returns empty arrays.

`templates/` contains examples and their catalog. `assets/grammar.wasm` is rebuilt
with `bun run build:tree-sitter-javascript`. Run language tests with
`bun run test -- run src/languages/javascript/tests`.

The `scope-and-objects` example demonstrates class instances, a shared mapping,
shadowing, mutation, rebinding and a cycle. Basic named classes support `new`,
constructors and `this` assignments. Inheritance, other methods, class fields and
complex constructor parameters are unsupported and produce explicit errors.
This interpreter supports a teaching subset, not the full browser/Node runtime.
`devSnapshot.ts` owns the browser regression snapshot.
