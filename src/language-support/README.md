# Adding a language

The public entry point is `LanguageDefinition` in `definition.ts`. Add a folder
under `src/languages/`, export its definition from `index.ts`, then add that entry
to `catalog.ts`. The switcher, templates, editor mode and session host read the
catalog. Shared components must not import a language implementation.

A definition provides a stable id, display name, editor language/registration,
template catalog (including persistence key), and a session factory. Use
`createSession` to own reactive watchers and runtime cleanup. Prepare parsers or
WASM asynchronously; actions wait for readiness. Disposal invalidates pending
activation and frees the runtime before parser trees.

When using `createSourceParser`, call `retain(tree)` before keeping AST nodes in
the runtime and keep its returned release function. The parser owns the current
editor tree and deletes obsolete parses unless leased by a runtime. Release a
lease only after clearing all AST references on reset, reinitialization or
disposal; retain it while paused or finished if source inspection still uses
those nodes. This preserves execution across edits without retaining edit history.

## Adapter contract v3

`contract/adapter.ts` defines lifecycle, state, version, recent events and nullable
capabilities: values, bytes, registers, disassembly, symbols and source inspection.
Return null for an absent capability. State/lens reads must track Vue changes;
plain runtimes normally read the adapter version internally in each accessor.
Increment the version after init, step, reset and other visible state changes.

- Optional `AdapterHandle.history` enables **Step Back** and the execution
  timeline. Expose reactive
  `firstStep`, `position` and `lastStep` in units of public `step()` calls.
  Position zero is the initialized program. Count the call that finishes or
  fails, including any partial effects. A bounded history can advance
  `firstStep` as old positions expire. The timeline spans `firstStep` through
  `lastStep` and keeps absolute step numbers as the window moves.
- Implement `history.seek(step, signal)` by replaying deterministic execution or
  restoring a saved state. Accept only visited integer positions in the
  current run. Publish the destination once, including its source, effects,
  output, error and recent events. Keep `version` increasing in both directions.
  The next `step()` continues at the restored position. Clear history on a
  source change, reset, fresh initialization or disposal.
- Return a promise for a slow seek. Keep the previous state readable while it
  runs. Check the optional `AbortSignal` before resuming work or publishing
  results. The host cancels pending playback on reset, edit or program change.
- `history.ts` provides `canSeek` for validating requests and `replayToStep`
  for advancing a private interpreter in short batches. See C++ and JavaScript
  for replay, or MIPS for a bounded history of recorded instructions.
- `contract/values.ts`: roots, lookup, references and referrers, with display-ready
  ValueNodes. Children express containment; references are edges, never children.
- Optional `ValuesLens.scopes()` enables the scope/object inspector. Return current,
  caller and global groups with stable scope keys and binding nodes. Block-shadowed
  names and recursive calls need separate identities. Heap roots appear once in the
  object list; references point to them through `pointer.targetRoot`.
- Optional `ValuesLens.scopeStack()` enables nested scope layers. It returns one
  shared `global` scope and `frames` in module-to-youngest-call order. Each frame
  has an opaque key, a display label, and lexical `scopes` ordered outer-to-inner,
  excluding that shared global. An optional `compactLabel` distinguishes calls
  at smaller scales. The module frame contains top-level block layers and
  call frames start with their parameter/body layer. Keep empty live layers so a
  block remains visible before its first binding initializes. Return at most one
  `activeFrameKey` and its innermost `activeScopeKey` (`global.key` at module
  level); both are null before initialization, after completion, and on error.
  Scope membership comes from these arrays, never from parsing language-specific
  keys. Bindings and globals reuse the same ValueNodes exposed by `scopes()` and
  `roots()`. Repeated projections preserve the same object identities.
  An optional `ValueScope.returnValue` exposes the result during a return pause.
  Include it in `roots()` and `at()` until the caller resumes, with no variable
  name. Keep its reference target alive through the handoff.
- `Loc.key`: stable identity across steps. Real byte locations have numeric
  addresses; object locations use opaque keys and `address: null`. A reference's
  `isNull` is authoritative; address zero is not universally reserved.
- `contract/display.ts`: root anchor/spacing hints. Edge and grid hints accompany
  values. `container: 'instance' | 'mapping'` selects attribute cards or key/value
  tables in both object views. Resolve language/type defaults inside the producer.
- `contract/source.ts`: plain one-based source ranges, variable occurrences and
  paused-statement read/write targets. The optional `current().accesses` provides
  one-based, end-exclusive operand ranges, including both roles for updates.
  Keep ASTs and editor objects private.
- `contract/effects.ts`: complete `lastStep` reads, observed writes and inferred
  changes. Publish a full operation independently of the 256-event history; retain
  partial effects on a failed operation. Clear them on init/reset. A value target's
  optional path is relative to its containing Loc. Empty arrays mean no effects
  reported, not proof no effects occurred.
- Memory regions describe their own scroll anchor and initial address. The memory
  lens may label reserved byte spans; the UI does not guess from region names.

A statement can span several calls. Keep the caller's operand records with its
frame. Publish each callee's own statement on pause, then restore the caller's
records when its expression completes. Capture indices and pointer targets
during evaluation to avoid repeating side effects.

JavaScript records binding and field accesses. C++ reports evaluated operands
and byte changes. MIPS reports explicit register inputs and byte/register
changes. A reference event alone cannot distinguish reading a reference from
installing a new edge.

Run `bun run test -- run` and `bun run test:e2e` after integration. Architecture
tests prohibit shared UI imports of runtimes/parser types and cross-language
implementation imports. The browser goldens exercise all language templates.
