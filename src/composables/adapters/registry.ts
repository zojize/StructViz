// src/composables/adapters/registry.ts
import type { InjectionKey, Ref } from 'vue'
import type { AdapterHandle } from './types'
import { inject, provide } from 'vue'

const ACTIVE_ADAPTER_KEY: InjectionKey<Ref<AdapterHandle>> = Symbol('active-adapter')

/**
 * Provide the active adapter to descendants. The argument is a Ref so the
 * host (typically pages/index.vue) can swap adapters when the user picks a
 * different language; descendants reading via useActiveAdapter() see the
 * swap reactively.
 */
export function provideAdapterRegistry(active: Ref<AdapterHandle>): void {
  provide(ACTIVE_ADAPTER_KEY, active)
}

/**
 * Inject the currently-active adapter handle. Throws with a helpful message
 * if no parent provided one — catches setup-time mistakes early. Returns a
 * reactive proxy that behaves like a plain AdapterHandle but tracks the
 * current value from the parent's ref.
 */
export function useActiveAdapter(): AdapterHandle {
  const adapterRef = inject(ACTIVE_ADAPTER_KEY)
  if (!adapterRef)
    throw new Error('useActiveAdapter: no adapter provided. Call provideAdapterRegistry in a parent component.')

  // Use a Proxy to make property access reactive while appearing as a plain object
  return new Proxy({} as AdapterHandle, {
    get(_, prop) {
      return Reflect.get(adapterRef.value, prop)
    },
  })
}
