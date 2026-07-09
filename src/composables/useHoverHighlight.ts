import type { ComputedRef, InjectionKey, Ref } from 'vue'
import type { Loc } from './adapters/values'
import { computed, inject, provide, readonly, shallowRef } from 'vue'

type HoverSource
  = | 'stack'
    | 'heap'
    | `byte-${string}`
    | 'ds'
    | 'field-table'

/**
 * A pointer arrow to draw on the memory-map views. Identity is Loc-based
 * (design §4): anchors, dedup sets, and comparisons all key on `Loc.key`;
 * byte-view geometry (scroll-to-target) reads `Loc.address` and skips
 * addressless locs.
 */
export interface PointerArrow {
  /** Location of the pointer scalar itself (source of the arrow). */
  source: Loc
  /** Length in bytes of the pointer scalar (so the overlay can anchor mid-cell). */
  sourceSize: number
  /** Location the pointer points at. */
  target: Loc
}

export interface HoverHighlight {
  loc: Readonly<Ref<Loc | null>>
  fieldLoc: Readonly<Ref<Loc | null>>
  source: Readonly<Ref<HoverSource | null>>
  /**
   * When the user hovers over a pointer, this holds the source/target info
   * so the arrow overlay and highlight overlays can light up both ends.
   */
  pointerArrow: Readonly<Ref<PointerArrow | null>>
  /**
   * Non-hover arrows currently being rendered (pinned selection + show-all
   *  toggle). MemoryMap writes these; AddressLink / overlays read them to
   *  decide whether to underline a pointer source or boost its highlight.
   */
  pinnedArrows: Readonly<Ref<readonly PointerArrow[]>>
  ambientArrows: Readonly<Ref<readonly PointerArrow[]>>
  /**
   * Union of every location key that is currently the tail (source) of an
   *  arrow being rendered. Consumed by AddressLink for its underline.
   */
  activeArrowSources: Readonly<ComputedRef<ReadonlySet<string>>>
  setHover: (loc: Loc | null, source: HoverSource | null) => void
  setField: (fieldLoc: Loc | null) => void
  setPointerArrow: (arrow: PointerArrow | null) => void
  setPinnedArrows: (arrows: readonly PointerArrow[]) => void
  setAmbientArrows: (arrows: readonly PointerArrow[]) => void
  clear: () => void
}

export const HOVER_HIGHLIGHT_KEY: InjectionKey<HoverHighlight> = Symbol('HoverHighlight')

export function provideHoverHighlight(): HoverHighlight {
  const loc = shallowRef<Loc | null>(null)
  const fieldLoc = shallowRef<Loc | null>(null)
  const source = shallowRef<HoverSource | null>(null)
  const pointerArrow = shallowRef<PointerArrow | null>(null)
  const pinnedArrows = shallowRef<readonly PointerArrow[]>([])
  const ambientArrows = shallowRef<readonly PointerArrow[]>([])

  const activeArrowSources = computed(() => {
    const s = new Set<string>()
    if (pointerArrow.value)
      s.add(pointerArrow.value.source.key)
    for (const a of pinnedArrows.value) s.add(a.source.key)
    for (const a of ambientArrows.value) s.add(a.source.key)
    return s as ReadonlySet<string>
  })

  const api: HoverHighlight = {
    loc: readonly(loc),
    fieldLoc: readonly(fieldLoc),
    source: readonly(source),
    pointerArrow: readonly(pointerArrow),
    pinnedArrows: readonly(pinnedArrows),
    ambientArrows: readonly(ambientArrows),
    activeArrowSources,
    setHover(l, s) {
      loc.value = l
      source.value = l === null ? null : s
      if (l === null)
        pointerArrow.value = null
    },
    setField(l) {
      fieldLoc.value = l
    },
    setPointerArrow(arrow) {
      pointerArrow.value = arrow
    },
    setPinnedArrows(arrows) {
      pinnedArrows.value = arrows
    },
    setAmbientArrows(arrows) {
      ambientArrows.value = arrows
    },
    clear() {
      loc.value = null
      fieldLoc.value = null
      source.value = null
      pointerArrow.value = null
    },
  }
  provide(HOVER_HIGHLIGHT_KEY, api)
  return api
}

export function useHoverHighlight(): HoverHighlight {
  const api = inject(HOVER_HIGHLIGHT_KEY)
  if (!api)
    throw new Error('useHoverHighlight() requires provideHoverHighlight() in an ancestor')
  return api
}
