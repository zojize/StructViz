<script setup lang="ts">
import type { Loc } from '~/composables/adapters/values'
import { computed, inject } from 'vue'
import { formatLoc } from '~/composables/interpreter/helpers'
import { NULL_ADDRESS } from '~/composables/interpreter/types'
import { HOVER_HIGHLIGHT_KEY } from '~/composables/useHoverHighlight'

const props = defineProps<{
  /** Location this link points at (a pointer's pre-resolved target). */
  loc: Loc
  /** Loc of this link itself (its own location in memory). When provided,
   *  the link can act as the visible anchor for an arrow originating here —
   *  the ArrowOverlay looks up `[data-pointer-source="<key>"]` so it can
   *  start a curve from the underline's center. Optional because
   *  AddressLink is also used in contexts where no arrow applies. */
  sourceLoc?: Loc
  /** Producer's own null verdict for this pointer target (PointerView.isNull).
   *  Object producers mint null targets as an addressless Loc (`address:
   *  null`, `key: 'null'`) — they never fabricate NULL_ADDRESS — so the
   *  byte-address fallback below can't see it; this is how that verdict
   *  reaches the view. Undefined when the caller isn't rendering a resolved
   *  pointer target (e.g. a plain referrer loc), falling back below. */
  isNull?: boolean
}>()

const emit = defineEmits<{
  navigate: [loc: Loc]
  hover: [loc: Loc | null]
}>()

// Byte producers mint NULL as `address === 0` (NULL_ADDRESS) and never pass
// `isNull` explicitly, so the fallback below still catches them. Object
// producers mint null targets as an addressless Loc instead — they never
// fabricate numeric addresses — so they DO mint null-target links, and the
// prop is how their PointerView.isNull verdict reaches this view.
const isNull = computed(() => props.isNull ?? (props.loc.address === NULL_ADDRESS))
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
      isNull ? 'text-red-400' : 'text-green-400',
      isArrowSource ? 'underline decoration-current decoration-2 underline-offset-2' : '',
    ]"
    :data-pointer-source="sourceLoc?.key"
    data-anchor-edge="bottom"
    @click.stop="!isNull && emit('navigate', loc)"
    @pointerenter="!isNull && emit('hover', loc)"
    @pointerleave="emit('hover', null)"
  >{{ label }}</span>
</template>
