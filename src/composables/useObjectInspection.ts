import type { InjectionKey, ShallowRef } from 'vue'
import type { HoverHighlight } from './useHoverHighlight'
import type { AdapterHandle } from '~/language-support/contract/adapter'
import type { Loc } from '~/language-support/contract/values'
import { computed, inject, provide, shallowRef, watch } from 'vue'
import { arrowOf } from '~/visualization/values'

const OBJECT_INSPECTION: InjectionKey<ObjectInspection> = Symbol('object-inspection')

/** One inspection identity across scopes, object fields, graph and editor. */
export function provideObjectInspection(adapter: Readonly<ShallowRef<AdapterHandle>>, hover: HoverHighlight) {
  const pinned = shallowRef<Loc | null>(null)
  const enabled = computed(() => !!adapter.value.values?.scopes)
  const activeLoc = computed(() => enabled.value ? hover.fieldLoc.value ?? hover.loc.value ?? pinned.value : null)
  const active = computed(() => activeLoc.value ? adapter.value.values?.at(activeLoc.value) ?? null : null)
  function clear() {
    pinned.value = null
    hover.clear()
  }
  watch(() => adapter.value, clear)
  watch(() => adapter.value.version.value, () => {
    if (!enabled.value)
      return
    const values = adapter.value.values
    if (pinned.value && !values?.at(pinned.value))
      pinned.value = null
    if (hover.loc.value && !values?.at(hover.loc.value))
      hover.setHover(null, null)
    if (hover.fieldLoc.value && !values?.at(hover.fieldLoc.value))
      hover.setField(null)
  })
  watch([active, enabled], ([node, isEnabled]) => {
    if (isEnabled)
      hover.setPointerArrow(node ? arrowOf(node) : null)
  }, { flush: 'sync' })
  const api = {
    enabled,
    pinned: computed(() => pinned.value),
    activeLoc,
    active,
    inspect(loc: Loc | null) {
      hover.setField(null)
      hover.setHover(loc, loc ? 'ds' : null)
      hover.setPointerArrow(active.value ? arrowOf(active.value) : null)
    },
    pin(loc: Loc) {
      pinned.value = pinned.value?.key === loc.key ? null : loc
    },
    clear,
  }
  provide(OBJECT_INSPECTION, api)
  return api
}
export type ObjectInspection = ReturnType<typeof provideObjectInspection>
export function useObjectInspection() {
  return inject(OBJECT_INSPECTION, null)
}
