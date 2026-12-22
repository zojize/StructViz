import type { AdapterHandle } from './contract/adapter'
import type { LanguageSession } from './definition'
import { effectScope, readonly, shallowRef } from 'vue'

/** Own every watcher and runtime resource created synchronously by a factory. */
export function createSession(setup: () => { adapter: AdapterHandle, prepare: () => Promise<void>, dispose?: () => void }): LanguageSession {
  const scope = effectScope(true)
  const resources = scope.run(setup)!
  const status = shallowRef<'loading' | 'ready' | 'error'>('loading')
  const error = shallowRef<string | null>(null)
  const session: LanguageSession = {
    adapter: resources.adapter,
    status: readonly(status),
    error: readonly(error),
    disposed: false,
    ready: Promise.resolve(),
    dispose() {
      if (session.disposed)
        return
      session.disposed = true
      scope.stop()
      resources.adapter.dispose()
      resources.dispose?.()
    },
  }
  session.ready = Promise.resolve().then(resources.prepare).then(() => {
    if (!session.disposed)
      status.value = 'ready'
  }).catch((cause: unknown) => {
    if (!session.disposed) {
      error.value = cause instanceof Error ? cause.message : String(cause)
      status.value = 'error'
    }
  })
  return session
}
