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
  const pendingSeek = shallowRef<AbortController>()
  function cancelPending() {
    generation++
    pendingSeek.value?.abort()
    pendingSeek.value = undefined
  }
  watch(definition, () => {
    cancelPending()
    session.value.dispose()
    session.value = activate()
    adapter.value = session.value.adapter
  }, { flush: 'sync' })
  onScopeDispose(() => {
    cancelPending()
    session.value.dispose()
  })
  // null hides the control for forward-only runtimes. A ready history may
  // start above zero when the runtime only retains recent snapshots.
  const canStepBack = computed(() => {
    const history = adapter.value.history
    if (!history)
      return null
    return !pendingSeek.value && session.value.status.value === 'ready' && history.position > history.firstStep
  })
  return {
    adapter,
    status: computed(() => session.value.status.value),
    error: computed(() => session.value.error.value),
    cancelPending,
    canStepBack,
    seeking: computed(() => !!pendingSeek.value),
    async stepBack() {
      const history = adapter.value.history
      if (!history || !canStepBack.value || session.value.disposed)
        return
      cancelPending()
      const operation = new AbortController()
      const task = history.seek(history.position - 1, operation.signal)
      if (!task)
        return
      pendingSeek.value = operation
      try {
        await task
      }
      catch (error) {
        if (!operation.signal.aborted)
          throw error
      }
      finally {
        if (pendingSeek.value === operation)
          pendingSeek.value = undefined
      }
    },
    async whenReady(action: () => void) {
      if (pendingSeek.value)
        return
      const active = session.value
      const requestedGeneration = generation
      await active.ready
      if (!active.disposed && active === session.value && generation === requestedGeneration && active.status.value === 'ready')
        action()
    },
  }
}
