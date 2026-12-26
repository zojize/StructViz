<script setup lang="ts">
import type { TemplateCatalog } from '~/language-support/definition'
import type { ProgramSource } from '~/language-support/useProgramDrafts'
import { onClickOutside } from '@vueuse/core'
import { computed, nextTick, shallowRef, useId, useTemplateRef } from 'vue'
import { sectionize } from '~/composables/templateSections'

const props = defineProps<{
  templates: TemplateCatalog
  source: ProgramSource
  hasDraft: boolean
  hasShared: boolean
}>()

const emit = defineEmits<{
  select: [source: ProgramSource]
}>()

const open = shallowRef(false)
const menuId = useId()
const picker = useTemplateRef<HTMLElement>('template-picker')
const trigger = useTemplateRef<HTMLButtonElement>('trigger')
const menu = useTemplateRef<HTMLElement>('menu')
onClickOutside(picker, () => open.value = false)
const selectedTemplateName = computed(() => props.source.kind === 'template' ? props.source.name : null)
const title = computed(() => selectedTemplateName.value ?? (props.source.kind === 'shared' ? 'Shared program' : 'My draft'))
const templateSections = computed(() => sectionize(Object.keys(props.templates.sources), props.templates.categories))

function select(source: ProgramSource) {
  emit('select', source)
  close()
}

async function moveFocus(direction: 1 | -1 | 'first' | 'last') {
  open.value = true
  await nextTick()
  const items = Array.from(menu.value?.querySelectorAll('button') ?? [])
  if (!items.length)
    return
  const index = items.findIndex(item => item === document.activeElement)
  if (direction === 'first' || direction === 'last' || index === -1) {
    items[direction === 'last' || direction === -1 ? items.length - 1 : 0].focus()
    return
  }
  items[(index + direction + items.length) % items.length].focus()
}

function leavePicker(event: FocusEvent) {
  if (event.relatedTarget instanceof Node && !picker.value?.contains(event.relatedTarget))
    open.value = false
}

function close() {
  if (!open.value)
    return
  open.value = false
  trigger.value?.focus()
}
</script>

<template>
  <div
    ref="template-picker"
    data-testid="template-picker"
    class="relative max-w-full min-w-0"
    @keydown.esc="close"
    @keydown.down.prevent="moveFocus(1)"
    @keydown.up.prevent="moveFocus(-1)"
    @focusout="leavePicker"
  >
    <button
      ref="trigger" type="button"
      aria-haspopup="menu"
      :aria-controls="open ? menuId : undefined"
      :aria-expanded="open"
      class="max-w-full flex items-center gap-1.5 rounded-lg bg-gray-100 px-2.5 py-1 text-xs font-medium transition-all dark:bg-white/5"
      :class="open ? 'text-vitesse-light dark:text-emerald-300' : 'text-gray-600 dark:text-gray-400'"
      @click.stop="open ? close() : moveFocus('first')"
    >
      <div class="i-carbon-code text-[0.85em]" />
      <span class="[overflow-wrap:anywhere] min-w-0">{{ title }}</span>
      <div class="i-carbon-chevron-down text-[0.7em] transition-transform" :class="open && 'rotate-180'" />
    </button>
    <Transition
      enter-active-class="transition-all duration-150 ease-out"
      enter-from-class="opacity-0 -translate-y-1 scale-95"
      leave-active-class="transition-all duration-100 ease-in"
      leave-to-class="opacity-0 -translate-y-1 scale-95"
    >
      <div
        v-if="open"
        :id="menuId"
        ref="menu"
        role="menu" aria-label="Programs"
        class="absolute left-0 top-full z-20 mt-1 max-h-80 max-w-[calc(100vw-1rem)] min-w-40 overflow-y-auto border border-gray-200 rounded-lg bg-white py-1 shadow-lg dark:border-gray-700 dark:bg-gray-800"
        @keydown.home.prevent="moveFocus('first')"
        @keydown.end.prevent="moveFocus('last')"
      >
        <div
          v-if="hasDraft || hasShared"
          class="mb-1 border-b border-gray-200 pb-1 dark:border-gray-700"
        >
          <div v-if="hasDraft" role="menuitem">
            <button
              type="button" tabindex="-1"
              class="w-full flex items-center gap-2 px-3 py-1.5 text-left text-xs text-vitesse-light font-medium hover:bg-vitesse/5 dark:text-emerald-300"
              @click="select({ kind: 'draft' })"
            >
              <span class="i-carbon-document" />
              My draft
            </button>
          </div>
          <div v-if="hasShared" role="menuitem">
            <button
              type="button" tabindex="-1"
              class="w-full flex items-center gap-2 px-3 py-1.5 text-left text-xs text-vitesse-light font-medium hover:bg-vitesse/5 dark:text-emerald-300"
              @click="select({ kind: 'shared' })"
            >
              <span class="i-carbon-share" />
              Shared program
            </button>
          </div>
        </div>
        <template v-for="section in templateSections" :key="section.title ?? '__flat__'">
          <div
            v-if="section.title"
            class="px-3 pt-2 text-[10px] text-gray-500 tracking-wide uppercase dark:text-gray-400"
          >
            {{ section.title }}
          </div>
          <div v-for="name in section.names" :key="name" role="menuitem">
            <button
              type="button" tabindex="-1"
              :data-testid="`template-${name}`"
              :aria-current="selectedTemplateName === name ? 'true' : undefined"
              class="[overflow-wrap:anywhere] w-full flex items-center gap-2 px-3 py-1.5 text-left text-xs transition-colors"
              :class="selectedTemplateName === name
                ? 'text-vitesse-light dark:text-emerald-300 bg-vitesse/5'
                : 'text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-gray-700/50'"
              @click="select({ kind: 'template', name })"
            >
              <div
                class="h-1.5 w-1.5 shrink-0 rounded-full"
                :class="selectedTemplateName === name ? 'bg-vitesse' : 'bg-transparent'"
              />
              {{ name }}
            </button>
          </div>
        </template>
      </div>
    </Transition>
  </div>
</template>

<style scoped>
@media (pointer: coarse) {
  button {
    min-block-size: 44px;
  }
}
</style>
