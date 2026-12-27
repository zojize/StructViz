<script setup lang="ts">
import { computed } from 'vue'
import { useHoverHighlight } from '~/composables/useHoverHighlight'
import { useStepHighlights } from '~/composables/useStepHighlights'
import { byteLoc } from '~/language-support/contract/values'
import { useActiveAdapter } from '~/language-support/injection'

const emit = defineEmits<{ jumpTo: [address: number] }>()
const adapter = useActiveAdapter()
const hover = useHoverHighlight()
const { lastStepRegisters } = useStepHighlights()

/** Registers have no byte address of their own. Use the pointee for both
 *  ends and let the overlay locate the tail via `data-pointer-source`.
 *  Use pointer movement or focus. Opening a pane can move a different row
 *  under a stationary pointer and fire pointerenter during the jump. */
function previewRegister(r: Row) {
  if (r.jumpTarget !== null && hover.pointerArrow.value?.target.address !== r.jumpTarget)
    hover.setPointerArrow({ source: byteLoc(r.jumpTarget), sourceSize: 4, target: byteLoc(r.jumpTarget) })
}
function onRowLeave() {
  // Leave must clear unconditionally (unlike enter): jumpTarget may have
  // changed since the preview began, so re-reading it here could skip the
  // clear and leave a stale arrow drawn; a no-op clear is harmless.
  hover.setPointerArrow(null)
}

interface Row {
  name: string
  purpose: string
  hex: string
  dec: string
  zero: boolean
  read: boolean
  written: boolean
  jumpTarget: number | null
  /** byteLoc key of jumpTarget — the `data-pointer-source` anchor value. */
  jumpKey: string | null
}
interface Section { key: string, rows: Row[] }

/**
 * Registers grouped into sections in first-appearance order of the register
 * lens's `info` group (result → args → temps → saved → special for MIPS).
 * Rendered only when the adapter exposes a register lens; the lens self-taps
 * the adapter version, so reads re-run after every step with no manual tap.
 */
const sections = computed<Section[]>(() => {
  const registers = adapter.value.registers
  if (!registers)
    return []
  const registerInfo = registers.info
  const regions = adapter.value.memory?.regions ?? []
  const { reads, writes } = lastStepRegisters.value
  const inRegion = (v: number) =>
    regions.some(r => v >= r.base && v < r.base + r.size)
  const makeRow = (name: string, purpose: string): Row => {
    const v = registers.read(name)
    const u = v >>> 0
    const jumpTarget = v !== 0 && inRegion(u) ? u : null
    return {
      name,
      purpose,
      hex: `0x${u.toString(16).padStart(8, '0')}`,
      dec: String(v | 0),
      zero: v === 0,
      read: reads.has(name),
      written: writes.has(name),
      jumpTarget,
      jumpKey: jumpTarget !== null ? byteLoc(jumpTarget).key : null,
    }
  }
  const out: Section[] = []
  for (const info of registerInfo) {
    let section = out.find(s => s.key === info.group)
    if (!section) {
      section = { key: info.group, rows: [] }
      out.push(section)
    }
    section.rows.push(makeRow(info.name, info.purpose))
  }
  return out
})

/** PC chip shown in the pane header — hex-formatted, null when the active
 *  language has no PC concept (cpp) or execution hasn't started. `state.pc`
 *  self-taps the adapter version. */
const pcHex = computed(() => {
  const p = adapter.value.state.pc
  return p === null ? null : `0x${(p >>> 0).toString(16).padStart(8, '0')}`
})
const halted = computed(() => adapter.value.state.halted)
const currentLine = computed(() => adapter.value.state.currentLocation?.line)
</script>

<template>
  <div class="min-h-0 flex flex-1 flex-col">
    <div class="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-x-2 border-b border-gray-200 rounded-t-lg bg-gray-50 px-1 py-1.5 dark:border-gray-700 dark:bg-gray-900 sm:px-2">
      <span class="text-[10px] text-gray-500 font-semibold tracking-wide uppercase dark:text-gray-400">
        Registers
      </span>
      <div v-if="pcHex !== null" class="[overflow-wrap:anywhere] flex flex-wrap items-center gap-x-1.5 text-[10px] text-gray-600 font-mono dark:text-gray-400">
        <span>PC={{ pcHex }}<span v-if="currentLine !== undefined" class="text-gray-400 dark:text-gray-500"> · L{{ currentLine }}</span></span>
        <span v-if="halted" class="rounded bg-gray-200 px-1.5 py-0.5 text-[9px] text-gray-600 tracking-wide uppercase dark:bg-gray-700 dark:text-gray-300">halted</span>
      </div>
    </div>

    <div class="[container-type:inline-size] scrollbar-hidden min-h-0 flex-1 overflow-y-auto px-2 py-1">
      <!-- One table (not one per section) so column x-positions stay
           consistent across every section — the five groups read as a
           single register file rather than five disconnected tables. -->
      <table class="w-full text-[11px] font-mono">
        <tbody v-for="(section, si) in sections" :key="section.key || '_flat'">
          <tr v-if="section.key">
            <td
              colspan="3"
              class="text-[10px] text-gray-500 tracking-wide font-sans uppercase dark:text-gray-400"
              :class="si === 0 ? 'pt-1 pb-0.5' : 'pt-2.5 pb-0.5'"
            >
              {{ section.key }}
            </td>
          </tr>
          <tr
            v-for="r in section.rows"
            :key="r.name"
            :data-testid="`register-row-${r.name}`"
            :data-access="r.written && r.read ? 'read write' : r.written ? 'write' : r.read ? 'read' : ''"
            :aria-description="r.written && r.read ? 'Read and changed' : r.written ? 'Changed' : r.read ? 'Read' : undefined"
            class="border-t border-gray-200/50 text-gray-700 transition-colors dark:border-gray-800/50 dark:text-gray-300"
            :class="[
              r.written ? 'bg-blue-500/15 dark:bg-blue-500/20' : '',
              !r.written && r.read ? 'bg-green-500/10 dark:bg-green-500/15' : '',
              r.zero && !r.read && !r.written ? 'opacity-45' : '',
            ]"
            @pointermove="previewRegister(r)"
            @pointerleave="onRowLeave()"
          >
            <td class="py-0.5 pr-3" :class="{ 'operand-read': r.read }" :title="r.purpose">
              {{ r.name }}
            </td>
            <!-- Jumpable rows stamp their hex value as the arrow's tail
                 anchor; left edge, so the arrow leaves toward the memory
                 columns sitting left of the register pane. -->
            <td
              class="py-0.5 pr-3"
              :data-pointer-source="r.jumpKey ?? undefined"
              :data-anchor-edge="r.jumpTarget !== null ? 'left' : undefined"
            >
              <button
                v-if="r.jumpTarget !== null"
                type="button"
                class="cursor-pointer rounded-sm underline decoration-gray-400 underline-offset-2 decoration-dotted dark:decoration-gray-500"
                :title="`Jump to ${r.hex} in memory`"
                :aria-label="`Jump to ${r.hex} in memory`"
                @focus="previewRegister(r)"
                @blur="onRowLeave()"
                @click="emit('jumpTo', r.jumpTarget)"
              >
                {{ r.hex }}
              </button>
              <span v-else>{{ r.hex }}</span>
            </td>
            <td class="py-0.5 text-right text-gray-400 dark:text-gray-500">
              {{ r.dec }}
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>

<style scoped>
@container (max-width: 8rem) {
  td:not(:only-child) {
    display: block;
    padding-inline-end: 0;
  }
}
button:focus-visible {
  outline: 2px solid currentColor;
  outline-offset: 1px;
}
@media (pointer: coarse) {
  button {
    min-inline-size: 44px;
    min-block-size: 44px;
  }
}
</style>
