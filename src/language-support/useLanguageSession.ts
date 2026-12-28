import type { Ref } from 'vue'
import type { LanguageDefinition } from './definition'
import { computed, onScopeDispose, shallowRef, watch } from 'vue'
import { canSeek } from './history'

export function useLanguageSession(definition: Readonly<Ref<LanguageDefinition>>, code: Ref<string>, isRunning: () => boolean) {
  function activate() {
    definition.value.editor.register?.()
    return definition.value.createSession(code, isRunning)
  }
  const session = shallowRef(activate())
  const adapter = shallowRef(session.value.adapter)
  let generation = 0
  const pendingSeek = shallowRef<{ step: number, controller: AbortController }>()
  function cancelPending() {
    generation++
    pendingSeek.value?.controller.abort()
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

  async function seek(step: number) {
    const history = adapter.value.history
    if (!history || session.value.disposed || session.value.status.value !== 'ready' || pendingSeek.value?.step === step)
      return
    // A drag can return to the displayed position while another step is rebuilding.
    if (step === history.position && pendingSeek.value)
      cancelPending()
    if (!canSeek(history, step))
      return
    cancelPending()
    const controller = new AbortController()
    const task = history.seek(step, controller.signal)
    if (!task)
      return
    pendingSeek.value = { step, controller }
    try {
      await task
    }
    catch (error) {
      if (!controller.signal.aborted)
        throw error
    }
    finally {
      if (pendingSeek.value?.controller === controller)
        pendingSeek.value = undefined
    }
  }

  return {
    adapter,
    status: computed(() => session.value.status.value),
    error: computed(() => session.value.error.value),
    cancelPending,
    canStepBack,
    seeking: computed(() => !!pendingSeek.value),
    pendingStep: computed(() => pendingSeek.value?.step),
    seek,
    async stepBack() {
      const history = adapter.value.history
      if (history && canStepBack.value)
        await seek(history.position - 1)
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
