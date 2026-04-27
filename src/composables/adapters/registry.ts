// src/composables/adapters/registry.ts
import type { InjectionKey, ShallowRef } from 'vue'
import type { AdapterHandle } from './types'
import { inject, provide } from 'vue'

const ACTIVE_ADAPTER_KEY: InjectionKey<ShallowRef<AdapterHandle>> = Symbol('active-adapter')

/**
 * Provide the active adapter to descendants. The argument is a ShallowRef so
 *  the host (typically pages/index.vue) can swap adapters when the user picks
 *  a different language; descendants reading via useActiveAdapter() see the
 *  swap reactively. ShallowRef avoids deep-unwrapping of nested refs inside
 *  AdapterHandle (e.g. version, recentEvents).
 */
export function provideAdapterRegistry(active: ShallowRef<AdapterHandle>): void {
  provide(ACTIVE_ADAPTER_KEY, active)
}

/**
 * Inject the currently-active adapter handle as a ShallowRef. Consumers
 *  access via `.value` — this is the canonical Vue pattern that makes runtime
 *  swaps reactive. Throws with a helpful message if no parent provided one.
 */
export function useActiveAdapter(): Readonly<ShallowRef<AdapterHandle>> {
  const adapterRef = inject(ACTIVE_ADAPTER_KEY)
  if (!adapterRef)
    throw new Error('useActiveAdapter: no adapter provided. Call provideAdapterRegistry in a parent component.')
  return adapterRef
}
