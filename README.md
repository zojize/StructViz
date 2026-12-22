# StructViz

An interactive data structure visualizer for C++, JavaScript, and MIPS. Step through code and inspect values, references, memory, and registers supported by each runtime.

> **Note:** StructViz interprets a subset of C++ — not the full language, but enough to visualize common data structures and algorithms.

## Features

- **Step-by-step execution** — run, pause, step, and reset with adjustable speed
- **Memory map** — side-by-side stack and heap view for byte-addressed languages
- **Scope and object inspector** — current/caller/module bindings, live objects, hover reference arrows, source highlights, and click-to-pin inspection for JavaScript
- **Data structure canvas** — draggable cards with SVG arrows showing pointer relationships
- **Tree-aware layout** — automatic detection and placement of tree/graph structures via pointer analysis
- **Current-expression highlighting** — see which variables are being read/written at each step
- **Annotation system** — customize arrow rendering with JSDoc-like comments on struct fields

## Scope and object inspection

Select **JavaScript → scope-layers** for the live rounded scope view, or
**scope-and-objects** to explore shared objects, class instances,
shadowed names and cycles. Hover a binding or field to trace its target; click to
pin it through execution steps. Drag graph cards to arrange objects, use the
background to pan, and use the zoom or Auto-layout controls to adjust the view.
**Scope layers** displays each live call as nested rounded rectangles, using the
same object cards. Shared global projections preserve object IDs across calls.
Use **Active call** to focus, or switch to **Inspector** for the table and graph.
Plain objects use key/value tables; class instances use named attribute cards.
The JavaScript runtime supports a teaching subset, including basic constructors;
see [JavaScript support](src/languages/javascript/README.md) for its limits.

## Supported C++ Subset

- Primitive types: `int`, `float`, `double`, `char`, `bool`
- Structs with fields and pointer members
- Arrays (stack-allocated, fixed-size)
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
