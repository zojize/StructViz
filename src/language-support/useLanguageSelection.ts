import type { LanguageDefinition } from './definition'
import { useLocalStorage } from '@vueuse/core'
import { computed } from 'vue'

export function useLanguageSelection(catalog: readonly LanguageDefinition[]) {
  const language = useLocalStorage('selected-language', catalog[0].id)
  if (language.value === 'mips-spim')
    language.value = 'mips'
  if (!catalog.some(entry => entry.id === language.value))
    language.value = catalog[0].id
  const selected = new Map(catalog.map(entry => [entry.id, useLocalStorage(entry.templates.storageKey, entry.templates.defaultName)]))
  const legacyMips = selected.get('mips')
  if (legacyMips?.value === 'array-sum-spim')
    legacyMips.value = 'array-sum'
  const definition = computed(() => catalog.find(entry => entry.id === language.value) ?? catalog[0])
  const selectedTemplateName = computed({
    get: () => selected.get(definition.value.id)!.value,
    set: (name: string) => { selected.get(definition.value.id)!.value = name },
  })
  const templateSource = computed(() => definition.value.templates.sources[selectedTemplateName.value] ?? '')
  return { language, definition, selectedTemplateName, templateSource }
}
