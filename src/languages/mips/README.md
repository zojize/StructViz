# MIPS

`index.ts` exports the definition. `adapter.ts` owns JsSpim loading, assembly,
instruction stepping, source/disassembly maps, register and byte views, and
runtime output. `helpers.ts` holds simulator translation helpers. `source.ts`
produces source ranges and labels for foreign code; `editor.ts` registers syntax
highlighting. `templates/` owns assembly examples and their catalog.

The editor follows the program counter. All instructions in a pseudo-instruction
expansion share its source line. The startup handler has its own listing unless
the program places instructions there with an explicit `.text` address.

The register panel displays explicit
general-purpose inputs of recognized decoded instructions and register changes
from the previous step. A register can be both read and changed. Implicit
operands and unrecognized instructions provide no read information.

Byte and register differences appear under `lastStep.changes`. A same-value
store cannot be detected through a difference. Allocations made with `sbrk`
remain navigable even when all their bytes are zero. The adapter exposes memory,
registers, disassembly and source inspection. Paused-statement targets are empty.

`history.ts` keeps up to 4,096 instructions. Each entry records the registers,
program counter, last user line, output length, events, effects and changes to
memory. Navigation updates a private memory image while JsSpim stays at the
furthest executed instruction. Step and Run reuse recorded results up to that
point, then resume the simulator.

Terminal output appears on the instruction that prints it, including prompts
without a trailing newline. A UTF-8 character appears when its last byte arrives.
Step Back and replay preserve blank lines and trailing spaces.

The upstream compiled simulator stays in the `vendor/jsspim` git submodule.
`assets/build.ts` serves/copies its wasm.js, wasm.wasm and wasm.data under the
existing jsspim asset URL; root Vite configuration installs that plugin. The
simulator is shared, so disposed sessions invalidate pending work and new sessions
assemble before stepping. Run `bun run test -- run src/languages/mips/tests` and
`bun run test:e2e` for full simulator execution. `devSnapshot.ts` owns the browser
golden format.
