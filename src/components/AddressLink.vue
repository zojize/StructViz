<script setup lang="ts">
import type { Loc } from '~/language-support/contract/values'
import { computed, inject } from 'vue'
import { HOVER_HIGHLIGHT_KEY } from '~/composables/useHoverHighlight'
import { formatLoc } from '~/visualization/values'

const props = defineProps<{
  /** Location this link points at (a pointer's pre-resolved target). */
  loc: Loc
  /** Loc of this link itself (its own location in memory). When provided,
   *  the link can act as the visible anchor for an arrow originating here —
   *  the ArrowOverlay looks up `[data-pointer-source="<key>"]` so it can
   *  start a curve from the underline's center. Optional because
   *  AddressLink is also used in contexts where no arrow applies. */
  sourceLoc?: Loc
  /** Nullness is supplied by the producer, never inferred from an address. */
  isNull?: boolean
}>()

const emit = defineEmits<{
  navigate: [loc: Loc]
  hover: [loc: Loc | null]
}>()

const isNull = computed(() => props.isNull === true)
const label = computed(() => isNull.value ? 'NULL' : formatLoc(props.loc))

// Inject optionally — AddressLink is used outside MemoryMap too (Monaco side
// panels, etc.), where the hover store isn't provided.
const hover = inject(HOVER_HIGHLIGHT_KEY, null)
const isArrowSource = computed(() => {
  if (!hover || props.sourceLoc === undefined)
    return false
  return hover.activeArrowSources.value.has(props.sourceLoc.key)
})
</script>

<template>
  <span
    class="cursor-pointer font-mono hover:underline"
    :class="[
      isNull ? 'text-rose-700 dark:text-rose-300' : 'text-green-800 dark:text-green-300',
      isArrowSource ? 'underline decoration-current decoration-2 underline-offset-2' : '',
    ]"
    :data-pointer-source="sourceLoc?.key"
    data-anchor-edge="bottom"
    @click.stop="!isNull && emit('navigate', loc)"
    @pointerenter="!isNull && emit('hover', loc)"
    @pointerleave="emit('hover', null)"
  >{{ label }}</span>
</template>
