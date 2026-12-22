# JavaScript

`index.ts` creates a session with a Tree-sitter parser and the generator-based
interpreter in `runtime/`. `adapter.ts` exposes state, events and completed-step
effects. `values.ts` projects the live store and `source.ts` maps syntax nodes
to editor ranges and paused-statement targets.

## Scopes and identity

`scopes()` lists the current, caller and module environments. `scopeStack()`
orders the module and live calls from oldest to youngest. Each frame lists
its lexical scopes from outermost to innermost. Module blocks stay in the module
frame. Only the global environment is shared with callees.

Bindings have distinct locations across shadowing and recursion. References
point to separate heap roots with stable IDs. The same object can appear in
several calls. A pending `returnValue` is available while the returning frame
is live, including references to freshly allocated objects. Collection, scope
exit, edits and reset remove stale inspection targets.

Objects and arrays have `address: null` and `size: 0`. Sparse arrays display
their logical length and stored entries. Terminal output summarizes holes.
String conversion rejects arrays longer than 1,000,000 slots to bound the
intermediate string.

## Execution

Step Back replays the program to the requested step using the retained syntax
tree. A separate interpreter rebuilds the call stack, object IDs and pending
expressions. Long replays yield to the browser between batches. The adapter
publishes the destination once and discards cancelled work.

The evaluator records binding and field accesses as they happen. Short-circuited
expressions contribute no operands. A step includes work performed before entering
a call. The paused statement in the callee shows its own operands. The caller
keeps its pending accesses until its statement completes.

The interpreter supports a teaching subset with named functions, lexical
`let` and `const`, arrays, objects and basic classes. Class instances support
`new`, constructors and `this` assignments. Closures, first-class functions,
inheritance, class fields and general methods are outside the subset.
If a nested function references an enclosing local, execution stops at that
reference. A shared global with the same spelling keeps its own value.

Try `scope-layers` for nested calls, mutation, shadowing and a value escaping
its block. Use `scope-and-objects` for class instances, shared mappings and cycles.

## Development

- Rebuild `assets/grammar.wasm` with `bun run build:tree-sitter-javascript`.
- Run `bun run test -- run src/languages/javascript/tests` for interpreter and adapter tests.
- `devSnapshot.ts` supplies the store snapshots for browser regression tests.
