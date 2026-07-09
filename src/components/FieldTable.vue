<script setup lang="ts">
import type { ValueNode } from '~/composables/adapters/values'
import { computed } from 'vue'
import AddressLink from '~/components/AddressLink.vue'
import DSValue from '~/components/DSValue.vue'
import { useActiveAdapter } from '~/composables/adapters/registry'
import { formatAddr, formatSymbol } from '~/composables/interpreter/helpers'
import { useHoverHighlight } from '~/composables/useHoverHighlight'

const props = defineProps<{
  /** Root value node to display (struct, array, or scalar). */
  node: ValueNode
  changedAddresses: ReadonlySet<number>
  /** Optional byte-level detail when a specific byte was clicked in the byte
   *  map — highlights the "Byte detail" banner (path/type/padding). */
  byteDetail?: {
    address: number
    byte: number
    path: readonly (string | number)[]
    typeLabel: string
    isPadding: boolean
    /** Nearest in-scope symbol owning this address (cpp only, from the
     *  symbols lens); null when none — MIPS or a heap byte (anonymous root). */
    symbol: { name: string, offset: number } | null
  } | null
}>()

const emit = defineEmits<{
  navigate: [address: number]
}>()

const adapter = useActiveAdapter()
const hover = useHoverHighlight()

const address = computed(() => props.node.loc.address!)
const structName = computed(() => props.node.kind === 'struct' ? props.node.typeLabel : null)
const isArray = computed(() => props.node.kind === 'array')
const region = computed<'stack' | 'heap' | 'global'>(() =>
  props.node.scope === 'heap' ? 'heap' : props.node.scope === 'global' ? 'global' : 'stack',
)

interface FieldRow {
  key: string
  name: string
  node: ValueNode
  changed: boolean
  isPadding: boolean
}

/** Struct fields as flat rows: array fields explode to one row per element
 *  (n-d arrays recurse with subscript prefixes), padding fields surface as
 *  greyed rows so every byte is accounted for (design pinned decision 3). */
const fields = computed((): FieldRow[] => {
  if (props.node.kind !== 'struct')
    return []
  const rows: FieldRow[] = []

  function pushLeaf(name: string, n: ValueNode) {
    rows.push({
      key: n.loc.key,
      name,
      node: n,
      changed: props.changedAddresses.has(n.loc.address!),
      isPadding: n.kind === 'padding',
    })
  }

  function flattenArray(prefix: string, arrayNode: ValueNode) {
    for (const el of arrayNode.children()) {
      if (el.kind === 'array')
        flattenArray(prefix + el.label, el)
      else
        pushLeaf(prefix + el.label, el)
    }
  }

  for (const child of props.node.children()) {
    if (child.kind === 'array') {
      flattenArray(child.label, child)
      continue
    }
    pushLeaf(child.label, child)
  }
  return rows
})

interface RefEntry {
  address: number
  label: string
}

/** Pointer leaves whose target's owning root contains this allocation
 *  ("referenced by"), from the values lens's inverted index. */
const referencedBy = computed((): RefEntry[] =>
  (adapter.value.values?.referrersOf(address.value) ?? []).map(r => ({
    address: r.loc.address!,
    label: formatAddr(r.loc.address!),
  })),
)
</script>

<template>
  <div data-testid="field-table" class="flex flex-col gap-2">
    <!-- Byte-level detail banner (shown whenever a byte was clicked in the byte map) -->
    <div
      v-if="byteDetail"
      class="rounded bg-gray-100 p-2 text-xs font-mono dark:bg-gray-800"
    >
      <div class="mb-1 text-[10px] text-gray-500 tracking-wide uppercase dark:text-gray-400">
        Byte detail
      </div>
      <dl class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
        <dt class="text-gray-500 dark:text-gray-400">
          address
        </dt>
        <dd class="text-orange-600 font-semibold dark:text-orange-300">
          0x{{ byteDetail.address.toString(16).padStart(4, '0') }}
        </dd>
        <template v-if="byteDetail.symbol">
          <dt class="text-gray-500 dark:text-gray-400">
            symbol
          </dt>
          <dd class="text-gray-700 dark:text-gray-300">
            {{ formatSymbol(byteDetail.symbol) }}
          </dd>
        </template>
        <dt class="text-gray-500 dark:text-gray-400">
          offset
        </dt>
        <dd class="text-gray-700 dark:text-gray-300">
          +{{ byteDetail.address - address }}
        </dd>
        <template v-if="byteDetail.path.length">
          <dt class="text-gray-500 dark:text-gray-400">
            path
          </dt>
          <dd class="text-gray-700 dark:text-gray-300">
            {{ byteDetail.path.join('.') }}
          </dd>
        </template>
        <dt class="text-gray-500 dark:text-gray-400">
          type
        </dt>
        <dd class="text-gray-700 dark:text-gray-300">
          <span v-if="byteDetail.isPadding" class="text-gray-400 italic dark:text-gray-500">padding byte</span>
          <span v-else>{{ byteDetail.typeLabel }}</span>
        </dd>
        <dt class="text-gray-500 dark:text-gray-400">
          raw byte
        </dt>
        <dd>
          <span class="text-orange-600 font-semibold dark:text-orange-300">
            0x{{ byteDetail.byte.toString(16).padStart(2, '0') }}
          </span>
          <span class="ml-1 text-gray-400 dark:text-gray-500">({{ byteDetail.byte }})</span>
        </dd>
      </dl>
    </div>

    <div class="flex items-center gap-2">
      <span v-if="structName" class="text-accent-cyan font-bold">{{ structName }}</span>
      <span class="text-xs text-gray-500 font-mono">at {{ formatAddr(address) }}</span>
      <span
        class="rounded px-1.5 py-0.5 text-[10px]"
        :class="{
          'bg-green-100 text-green-700 dark:bg-green-900 dark:text-green-300': region === 'heap',
          'bg-blue-100 text-blue-700 dark:bg-blue-900 dark:text-blue-300': region === 'stack',
          'bg-gray-200 text-gray-600 dark:bg-gray-700 dark:text-gray-300': region === 'global',
        }"
      >{{ region }}</span>
    </div>
    <!-- Array / general: recursive rendering -->
    <div v-if="isArray" class="rounded bg-gray-100 p-2 dark:bg-gray-800">
      <DSValue
        :node="node"
        @navigate="emit('navigate', $event)"
      />
    </div>

    <!-- Struct fields -->
    <div v-else-if="fields.length" class="rounded bg-gray-100 dark:bg-gray-800">
      <template v-for="field in fields" :key="field.key">
        <!-- Padding: greyed row accounting for the inter-field gap bytes -->
        <div
          v-if="field.isPadding"
          class="flex items-center justify-between border-b border-gray-200 px-3 py-1.5 text-xs font-mono italic last:border-b-0 dark:border-gray-700"
        >
          <span class="text-gray-400 dark:text-gray-500">padding</span>
          <span class="text-[10px] text-gray-400 dark:text-gray-500">{{ field.node.size }} bytes</span>
        </div>
        <!-- Complex value (struct/array): own row with value below -->
        <div
          v-else-if="field.node.kind === 'struct' || field.node.kind === 'array'"
          :data-testid="`field-${field.name}`"
          class="border-b border-gray-200 px-3 py-1.5 text-xs font-mono last:border-b-0 dark:border-gray-700"
          :class="{ 'bg-yellow-500/10': field.changed }"
        >
          <div class="flex items-baseline gap-2">
            <span class="text-gray-400">{{ field.name }}:</span>
            <span class="text-[10px] text-gray-600">{{ field.node.typeLabel }}</span>
          </div>
          <div class="pl-2 pt-0.5">
            <DSValue
              :node="field.node"
              @navigate="emit('navigate', $event)"
            />
          </div>
        </div>
        <!-- Simple value: inline row -->
        <div
          v-else
          :data-testid="`field-${field.name}`"
          class="flex items-center justify-between border-b border-gray-200 px-3 py-1.5 text-xs font-mono last:border-b-0 dark:border-gray-700"
          :class="{ 'bg-yellow-500/10': field.changed }"
        >
          <span class="text-gray-400">{{ field.name }}</span>
          <div class="flex items-center gap-2">
            <span class="text-[10px] text-gray-600">{{ field.node.typeLabel }}</span>
            <AddressLink
              v-if="field.node.kind === 'pointer'"
              :address="field.node.pointer?.target.address ?? 0"
              @navigate="emit('navigate', $event)"
            />
            <span v-else class="text-orange-600 font-bold dark:text-orange-300">{{ field.node.display }}</span>
          </div>
        </div>
      </template>
    </div>
    <div v-else class="rounded bg-gray-100 px-3 py-2 text-xs font-mono dark:bg-gray-800">
      <span class="text-[10px] text-gray-600">{{ node.typeLabel }}</span>
      <span class="ml-2 text-orange-600 font-bold dark:text-orange-300">{{ node.display }}</span>
    </div>

    <!-- Referenced by -->
    <div v-if="referencedBy.length > 0" class="mt-2 border-t border-gray-200 pt-2 dark:border-gray-700">
      <div class="mb-1 text-[10px] text-gray-500 tracking-wide uppercase">
        Referenced by
      </div>
      <div class="flex flex-wrap gap-1">
        <AddressLink
          v-for="ref in referencedBy"
          :key="ref.address"
          :address="ref.address"
          class="text-xs"
          @navigate="emit('navigate', $event)"
          @hover="(addr) => { hover.setField(addr); hover.setHover(addr, 'field-table') }"
        />
      </div>
    </div>
  </div>
</template>
