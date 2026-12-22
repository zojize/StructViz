import { shallowRef } from 'vue'

/** Keep the latest edits available across switches even when storage is full. */
export function createDraftStorage() {
  const pending = new Map<string, string>()
  const saveError = shallowRef<{ message: string } | null>(null)
  let migrationTarget: string | undefined

  function read(key: string, session = false) {
    try {
      return pending.get(key) ?? (session ? sessionStorage : localStorage).getItem(key)
    }
    catch {
      return null
    }
  }

  function save(key: string, value: string, session = false) {
    // Until the old buffer is safely copied, its original language is the
    // only way to identify it on the next visit.
    if (migrationTarget && key === 'selected-language')
      return
    try {
      const storage = session ? sessionStorage : localStorage
      storage.setItem(key, value)
      if (key === migrationTarget) {
        storage.removeItem('code')
        migrationTarget = undefined
      }
      pending.delete(key)
      if (!pending.size)
        saveError.value = null
    }
    catch {
      pending.set(key, value)
      saveError.value = { message: 'Could not save changes in this browser. Copy your code before leaving.' }
    }
  }

  // Migrate before resolving the link: the old buffer belongs to the
  // previously selected language, even on the first visit after upgrading.
  function migrate(key: string) {
    const legacy = read('code')
    if (legacy === null)
      return
    migrationTarget = key
    save(key, read(key) ?? legacy)
  }

  return { read, save, migrate, saveError }
}
