# StructViz

An interactive data structure visualizer for C++, JavaScript, and MIPS. Step through code and inspect values, references, memory, and registers supported by each runtime.

C++ and JavaScript support teaching subsets. See [C++ support](src/languages/cpp/README.md) and [JavaScript support](src/languages/javascript/README.md) for details.

## Features

- **Step-by-step execution** — run, pause, step forward or back, and reset with adjustable speed
- **Memory map** — side-by-side stack and heap view for byte-addressed languages
- **Scope and object inspector** — current/caller/module bindings, live objects, hover reference arrows, source highlights, and click-to-pin inspection for JavaScript
- **Data structure canvas** — draggable cards with SVG arrows showing pointer relationships
- **Tree-aware layout** — automatic detection and placement of tree/graph structures via pointer analysis
- **Current-expression highlighting** — see which variables are being read/written at each step
- **Annotation system** — customize arrow rendering with JSDoc-like comments on struct fields

## Drafts and shared links

StructViz saves one draft per language in this browser. Switch back to a
language to resume your draft. You can browse examples and return to **My draft**
in the program picker. Editing an example replaces that language’s draft.

A link opens as **Shared program** in the picker. Edits to this copy survive a
refresh in the same tab. Use **Copy share link** to keep a snapshot before
closing the tab.

## Navigate execution

Use **Step Back** to revisit the previous step or drag the timeline to jump
between steps. The numbers show the selected step and the furthest step
reached. Dragging pauses playback. Release to jump or press Escape to cancel.
With the timeline focused, use the arrow keys to move one step and Home or End
to reach the earliest or latest available step.

You can revisit a step after the program finishes or hits an error. **Step**
and **Run** continue from the restored state. Editing the code, changing
programs or resetting clears the history.

C++ and JavaScript can return to the start of the run. MIPS keeps the last
4,096 instructions. Moving forward through recorded instructions restores
their output without repeating system calls.

## Inspect scopes and references

Choose **JavaScript → scope-layers** and step into `inspect`, then `stamp`.
The innermost rectangle holds the shared globals. Each surrounding layer holds
the variables introduced by a function or block.

- **Active call** follows execution at normal size. Select a caller in the call
  stack to inspect its paused state until the next step. **All calls** fits the
  whole stack on the canvas. Select a call heading or a miniature frame to open
  it at full size.
- Hover or focus a binding to follow its arrow. A repeated ID such as `#1`
  identifies one object within the run. Dashed outlines show its other references.
  Click to pin and press Escape to clear. Inspect **Return value** before stepping
  back to the caller.
- Drag a handle to move a card inside its scope. With the handle focused, use
  arrow keys or activate the move buttons. Drag the background to pan, or focus
  the canvas and use arrow keys.
- Switch to **Inspector** for the scope list, object cards and draggable graph.
  The **scope-and-objects** example includes class instances, mappings and a cycle.

## Read execution highlights

In C++ and JavaScript the yellow background marks the paused statement.
A dotted underline marks a read and a solid underline marks a write. An update
such as `i++` shows both. In `a[i] = 4`, the brackets mark the written slot and
`i` is read. In `*ptr = 4`, the pointer is read and the pointed-to value changes.
A red wavy underline marks the failing expression when the interpreter can
identify it. The terminal keeps any output printed before the error.

In MIPS the editor follows the program counter. Register highlights describe
inputs and value changes from the preceding instruction.

## Supported C++ Subset

- Primitive types: `int`, `float`, `double`, `char`, `bool`
- Single-byte character literals and adjacent string literals with escapes
- Writable character arrays such as `char s[] = "hi"` and read-only access through `const char *`
- Terminal output with `cout` or `std::cout`, chained `<<`, and `endl` or `std::endl`
- `printf` and `std::printf` with `%d`, `%i`, `%u`, `%f` (including `%.2f`), `%c`, `%s`, `%p`, `%x`, `%X`, and `%%`
- Structs with fields and pointer members
- Fixed-size arrays with positive integer literal bounds, including octal and hexadecimal
- Pointers, `new`/`delete`, `nullptr`
- Functions with parameters and return values
- Control flow: `if`/`else`, `while`, `for`
- Operators: arithmetic, comparison, logical, assignment, address-of (`&`), dereference (`*`)

## Annotations

Add JSDoc comments before struct definitions or fields to control visualization:

```cpp
/** @arrow-anchor closest @arrow-size 30 */
struct ListNode {
  int data;
  /** @arrow-position right @arrow-color #4ade80 @arrow-style horizontal */
  ListNode *next;
};
```

| Tag                     | Scope  | Values                                        | Description                               |
| ----------------------- | ------ | --------------------------------------------- | ----------------------------------------- |
| `@arrow-position`       | field  | `right` `left` `dynamic`                      | Arrow direction from this field           |
| `@arrow-style`          | field  | `bezier` `straight` `horizontal` `orthogonal` | Arrow path shape                          |
| `@arrow-fallback-style` | field  | `bezier` `straight` `orthogonal`              | Fallback when primary style can't connect |
| `@arrow-color`          | field  | any CSS color                                 | Custom arrow color                        |
| `@arrow-anchor`         | struct | `center` `closest`                            | Where arrows land on the target           |
| `@arrow-size`           | struct | number (px)                                   | Gap between connected items               |

## Language architecture

Each language lives in `src/languages/<id>/`, including its runtime integration,
source analysis, templates, assets, and tests. Shared views consume the capability
contract in `src/language-support/contract/`. See
[Adding a language](src/language-support/README.md) for the interface and lifecycle.

## Development

```bash
bun install
bun run dev
```

### Commands

| Command             | Description            |
| ------------------- | ---------------------- |
| `bun run dev`       | Start dev server       |
| `bun run build`     | Production build       |
| `bun run typecheck` | Type checking          |
| `bun run lint`      | Lint                   |
| `bun run test`      | Unit tests             |
| `bun run test:e2e`  | E2E tests (Playwright) |

## Tech Stack

- [Vue 3](https://vuejs.org/) + [TypeScript](https://www.typescriptlang.org/) + [Vite](https://vite.dev/)
- [Monaco Editor](https://microsoft.github.io/monaco-editor/) for code editing
- [Tree-sitter](https://tree-sitter.github.io/) (WASM) for C++ parsing
- [UnoCSS](https://unocss.dev/) for styling

## Acknowledgements

- Theme and project scaffold inspired by [Vitesse](https://github.com/antfu-collective/vitesse) by [Anthony Fu](https://github.com/antfu)
