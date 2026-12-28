<script setup lang="ts">
import { useId, useTemplateRef, watch } from 'vue'

// Info modal: documents the app's UI with inline button visuals so the
// reader can see exactly what to click for each action. Purely presentational
// — the buttons here don't trigger anything, they're visual placeholders
// styled identically to their toolbar counterparts so the docs stay in sync
// with the real UI via the `icon-btn` utility class.

const props = defineProps<{
  open: boolean
  hasHistory: boolean
}>()

const emit = defineEmits<{
  'update:open': [value: boolean]
}>()
const dialog = useTemplateRef<HTMLDialogElement>('dialog')
const titleId = useId()
watch([() => props.open, dialog], ([open, element]) => {
  if (open && element && !element.open)
    element.showModal()
  else if (!open && element?.open)
    element.close()
}, { flush: 'post' })
function onClose() {
  if (dialog.value && !dialog.value.open) {
    dialog.value.returnValue = ''
    emit('update:open', false)
  }
}

// Preserve click-outside dismissal in browsers without closedby. Requiring
// both ends outside prevents a text-selection drag from closing the dialog.
let pressedOutside = false
function outside(event: PointerEvent) {
  const rect = dialog.value!.getBoundingClientRect()
  return event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom
}
function onPointerDown(event: PointerEvent) {
  pressedOutside = !('closedBy' in HTMLDialogElement.prototype) && outside(event)
}
function onPointerUp(event: PointerEvent) {
  if (pressedOutside && outside(event))
    dialog.value?.close()
  pressedOutside = false
}
</script>

<template>
  <Teleport to="body">
    <dialog
      ref="dialog" class="help-dialog relative m-auto max-h-[85dvh] max-w-2xl overflow-y-auto border border-gray-200 rounded-xl bg-white p-6 text-gray-800 shadow-xl dark:border-gray-700 dark:bg-gray-900 dark:text-gray-200"
      :aria-labelledby="titleId" closedby="any"
      @close="onClose" @pointerdown="onPointerDown" @pointerup="onPointerUp" @pointercancel="pressedOutside = false"
    >
      <form method="dialog">
        <button
          class="help-close absolute right-2 top-2 flex items-center justify-center rounded text-gray-400 hover:text-gray-600 dark:hover:text-gray-300"
          aria-label="Close help" autofocus
        >
          <div class="i-carbon-close h-4 w-4" aria-hidden="true" />
        </button>
      </form>

      <h2 :id="titleId" class="mb-4 text-base text-gray-800 font-semibold dark:text-gray-200">
        How to use
      </h2>

      <div class="text-xs text-gray-600 leading-relaxed space-y-5 dark:text-gray-400">
        <section>
          <h3 class="mb-1.5 text-sm text-gray-700 font-medium dark:text-gray-300">
            Following execution
          </h3>
          <ul class="list-disc pl-4 space-y-1">
            <li>
              In C++ and JavaScript, yellow marks the statement you just stepped through.
              A <span class="operand-read">dotted underline</span> marks a read and a
              <span class="operand-write">solid underline</span> marks a write. An update such as <code>i++</code> has both.
            </li>
            <li>In MIPS, yellow follows the program counter. Register highlights show inputs and changed values from the previous instruction.</li>
          </ul>
        </section>

        <section>
          <h3 class="mb-1.5 text-sm text-gray-700 font-medium dark:text-gray-300">
            JavaScript scopes
          </h3>
          <ul class="list-disc pl-4 space-y-1">
            <li>Choose <b>scope-layers</b> and step into a function. Select a caller to inspect its locals until the next step, or choose <b>All calls</b> to compare frames.</li>
            <li>Hover or pin a reference to follow its arrow. Dashed outlines mark other references to the same object. The same ID, such as <code>#1</code>, always refers to the same object within a run.</li>
            <li>At <code>return</code>, inspect <b>Return value</b> before the call disappears. Switch to <b>Inspector</b> to see the object graph.</li>
          </ul>
        </section>

        <section>
          <h3 class="mb-1.5 text-sm text-gray-700 font-medium dark:text-gray-300">
            Playback
          </h3>
          <ul class="list-disc pl-4 space-y-1">
            <li>
              <span class="inline-flex items-center align-middle">
                <span class="toolbar-group">
                  <span class="pointer-events-none icon-btn"><div class="i-carbon-reset" /></span>
                </span>
              </span>
              clears execution state and returns to editing.
            </li>
            <li>
              <span class="inline-flex items-center align-middle">
                <span class="toolbar-group">
                  <span class="pointer-events-none icon-btn"><div class="i-carbon-play-filled" /></span>
                </span>
              </span>
              plays through continuously at the selected speed; while running it
              turns into
              <span class="inline-flex items-center align-middle">
                <span class="toolbar-group">
                  <span class="pointer-events-none icon-btn"><div class="i-carbon-pause-filled text-vitesse" /></span>
                </span>
              </span>
              to let you pause.
            </li>
            <li v-if="hasHistory">
              <span class="inline-flex items-center align-middle" role="img" aria-label="Step Back">
                <span class="toolbar-group">
                  <span class="pointer-events-none icon-btn"><div class="i-carbon-skip-back-filled" /></span>
                </span>
              </span>
              pauses execution and returns to the previous step.
            </li>
            <li>
              <span class="inline-flex items-center align-middle">
                <span class="toolbar-group">
                  <span class="pointer-events-none icon-btn"><div class="i-carbon-skip-forward-filled" /></span>
                </span>
              </span>
              advances to the next step.
            </li>
            <li v-if="hasHistory">
              Drag the timeline to revisit a step. Use the arrow keys to move one step,
              or Home and End to jump to the earliest and latest available steps.
            </li>
            <li>
              In C++, add <code>breakpoint()</code> where you want <i>Run</i> to pause.
            </li>
            <li>
              Use <b>Copy share link</b> to share your language and source code.
            </li>
          </ul>
        </section>

        <section>
          <h3 class="mb-1.5 text-sm text-gray-700 font-medium dark:text-gray-300">
            Memory Map
          </h3>
          <ul class="list-disc pl-4 space-y-1">
            <li>
              Two tabs:
              <span class="inline-block rounded bg-gray-500/10 px-2 py-0.5 text-[0.7rem] font-semibold">Allocations</span>
              shows one card per live allocation;
              <span class="inline-block rounded bg-gray-500/10 px-2 py-0.5 text-[0.7rem]">Bytes</span>
              shows a raw hex dump grouped by region.
            </li>
            <li>
              The stack view shows the C++ abstract machine (every variable has an
              address, as at -O0); real compilers may promote locals to registers —
              the MIPS templates show that level directly.
            </li>
            <li>
              Left-border color on allocation cards marks the current statement:
              <b class="text-blue-700 dark:text-blue-400">blue</b> = write target,
              <b class="text-green-700 dark:text-green-400">green</b> = read source,
              <b class="text-yellow-700 dark:text-yellow-400">yellow</b> = changed this step.
            </li>
            <li>
              <span class="inline-block border border-gray-500/25 rounded px-2 py-0.5 text-[0.7rem] tracking-wider font-mono">arrows</span>
              (top-right) draws every live pointer as a soft green arrow at once.
              Primary (violet/amber) arrows still render on top when you hover a
              pointer or select one.
            </li>
            <li>
              <span class="inline-block border border-gray-500/25 rounded px-2 py-0.5 text-[0.7rem] tracking-wider font-mono">LE</span>
              in Bytes view byte-swaps every scalar between little- and big-endian.
            </li>
            <li>Hover a byte / card to cross-highlight the matching item in the DS view, and vice versa.</li>
            <li>Hover a variable name in the sidebar to highlight its declaration line in the editor.</li>
            <li>Click any cell to open a byte-level detail panel.</li>
          </ul>
        </section>

        <section>
          <h3 class="mb-1.5 text-sm text-gray-700 font-medium dark:text-gray-300">
            Data Structure view
          </h3>
          <ul class="list-disc pl-4 space-y-1">
            <li>Structs and standalone variables render as cards; arrows show pointer connections (tree edges, back-links, cycles, dangling pointers).</li>
            <li>Primitive pointers (e.g. <code>int *p = &amp;x;</code>) also get arrows — every live pointer in the program has one.</li>
            <li><b>Drag</b> a card to reposition it. Drops are one-shot: the next auto-layout trigger will re-lay the canvas.</li>
            <li><b>Scroll</b> / two-finger swipe to pan. <b>Cmd/Ctrl+scroll</b> (or trackpad pinch) to zoom around the cursor.</li>
            <li>
              Zoom toolbar (top-right):
              <span class="mx-0.5 inline-flex items-center gap-0.5 rounded bg-gray-200/80 p-0.5 align-middle shadow-sm dark:bg-gray-700/80">
                <span class="rounded p-1"><div class="i-carbon-zoom-out h-3.5 w-3.5" /></span>
                <span class="min-w-10 rounded px-1 text-center text-[10px] font-mono">100%</span>
                <span class="rounded p-1"><div class="i-carbon-zoom-in h-3.5 w-3.5" /></span>
                <span class="mx-0.5 h-4 w-px bg-gray-400/40" />
                <span class="rounded p-1"><div class="i-carbon-flow h-3.5 w-3.5" /></span>
              </span>
              — zoom out / reset (click %) / zoom in / <i>Auto-layout</i>.
            </li>
            <li>After each step the canvas auto-compacts if content would overflow, then scales down to fit everything in view (capped at 1&times;, floored at 25%).</li>
            <li>Hover a pointer card or any arrow to see its primary (violet → amber) counterpart light up in the Memory Map.</li>
            <li>Click a card to open its detail panel.</li>
          </ul>
        </section>

        <section>
          <h3 class="mb-1.5 text-sm text-gray-700 font-medium dark:text-gray-300">
            Annotations
          </h3>
          <p>Add JSDoc comments before C++ struct fields (or the struct itself) to customize arrow rendering:</p>
          <pre class="mt-1.5 rounded bg-gray-100 p-2 text-[10px] font-mono dark:bg-gray-800"><code>/** @arrow-anchor closest @arrow-size 30 */
struct ListNode {
  int data;
  /** @arrow-position right
    * @arrow-color #4ade80
    * @arrow-style horizontal
    * @arrow-fallback-style orthogonal */
  ListNode *next;
};</code></pre>
          <p class="mt-2">
            The same field-level <code>@arrow-*</code> hints work before JavaScript object-literal properties:
          </p>
          <pre class="mt-1.5 rounded bg-gray-100 p-2 text-[10px] font-mono dark:bg-gray-800"><code>return { value: value, /** @arrow-color #4ade80 */ next: next };</code></pre>
          <p class="mt-2">
            <code>@viz-layout grid [cols]</code> renders an array variable as a 2D grid card instead of a flat
            list — place it directly above an array declaration in either C++ or JavaScript:
          </p>
          <pre class="mt-1.5 rounded bg-gray-100 p-2 text-[10px] font-mono dark:bg-gray-800"><code>/** @viz-layout grid 3 */
int board[9];</code></pre>
          <ul class="mt-2 list-disc pl-4 space-y-0.5">
            <li><b>@arrow-position</b> right | left | dynamic — which side of the card the arrow leaves from.</li>
            <li><b>@arrow-style</b> bezier | straight | horizontal | orthogonal.</li>
            <li><b>@arrow-fallback-style</b> used when <i>horizontal</i> can't connect (Y-misaligned).</li>
            <li><b>@arrow-color</b> any CSS color.</li>
            <li><b>@arrow-anchor</b> center | closest — where incoming arrows land on the target border (C++ struct-level).</li>
            <li><b>@arrow-size</b> gap in px between parent and child cards; gives pointer cards room to sit in the gutter (C++ struct-level).</li>
            <li><b>@viz-layout grid [cols]</b> array variables only (C++ or JS); omit <i>cols</i> to treat each element as a row (nested arrays), or give a column count to chunk a flat array row-major.</li>
          </ul>
        </section>
      </div>
    </dialog>
  </Teleport>
</template>

<style scoped>
.help-dialog {
  width: calc(100% - 2rem);
}
.help-dialog:modal {
  overscroll-behavior: contain;
}
.help-dialog::backdrop {
  background: #0006;
  overflow: hidden;
  overscroll-behavior: contain;
}
.help-close {
  min-width: 32px;
  min-height: 32px;
}
@media (pointer: coarse) {
  .help-close {
    min-width: 44px;
    min-height: 44px;
  }
}
</style>
