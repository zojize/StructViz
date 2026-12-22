import type { Ref } from 'vue'
import type { LanguageDefinition } from './definition'
import { computed, onScopeDispose, shallowRef, watch } from 'vue'

export function useLanguageSession(definition: Readonly<Ref<LanguageDefinition>>, code: Ref<string>, isRunning: () => boolean) {
  function activate() {
    definition.value.editor.register?.()
    return definition.value.createSession(code, isRunning)
  }
  const session = shallowRef(activate())
  const adapter = shallowRef(session.value.adapter)
  let generation = 0
  watch(definition, () => {
    generation++
    session.value.dispose()
    session.value = activate()
    adapter.value = session.value.adapter
  }, { flush: 'sync' })
  onScopeDispose(() => {
    generation++
    session.value.dispose()
  })
  return {
    adapter,
    status: computed(() => session.value.status.value),
    error: computed(() => session.value.error.value),
    cancelPending: () => { generation++ },
    async whenReady(action: () => void) {
      const active = session.value
      const requestedGeneration = generation
      await active.ready
      if (!active.disposed && active === session.value && generation === requestedGeneration && active.status.value === 'ready')
        action()
    },
  }
}
