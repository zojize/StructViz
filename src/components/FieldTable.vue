<script setup lang="ts">
import type { Loc, ValueNode } from '~/composables/adapters/values'
import { computed } from 'vue'
import AddressLink from '~/components/AddressLink.vue'
import DSValue from '~/components/DSValue.vue'
import { useActiveAdapter } from '~/composables/adapters/registry'
import { byteLoc } from '~/composables/adapters/values'
import { formatLoc, formatSymbol } from '~/composables/interpreter/helpers'
import { NULL_ADDRESS } from '~/composables/interpreter/types'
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
  navigate: [loc: Loc]
}>()

const adapter = useActiveAdapter()
const hover = useHoverHighlight()

/** Byte offset row needs a byte-backed root; null for addressless roots. */
const byteOffset = computed(() => {
  if (!props.byteDetail || props.node.loc.address === null)
    return null
  return props.byteDetail.address - props.node.loc.address
})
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
      changed: n.loc.address !== null && props.changedAddresses.has(n.loc.address),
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

/** Pointer leaves whose target's owning root contains this allocation
 *  ("referenced by"), from the values lens's inverted index. */
const referencedBy = computed((): Loc[] =>
  (adapter.value.values?.referrersOf(props.node.loc) ?? []).map(r => r.loc),
)

/** AddressLink / DSValue navigation bubbles a Loc straight up as the new
 *  selection (Loc-keyed navigate channel, design §4). An addressless JS target
 *  (`#id` heap card) navigates just like a byte-backed cpp allocation. */
function onNavigate(loc: Loc) {
  emit('navigate', loc)
}

/** Pointer target loc (byte-NULL when the pointer view is unreadable). */
function targetOf(n: ValueNode): Loc {
  return n.pointer?.target ?? byteLoc(NULL_ADDRESS)
}

/** Value-text color by scalar kind — string reads as a literal (teal),
 *  undefined as absence (muted italic); other scalars keep the number color.
 *  Mirrors DSValue.primitiveClass for the rows FieldTable renders inline. */
function valueClass(n: ValueNode): string {
  if (n.kind === 'undefined')
    return 'text-gray-400 italic dark:text-gray-500'
  if (n.kind === 'string')
    return 'text-teal-600 font-bold dark:text-teal-300'
  return 'text-orange-600 font-bold dark:text-orange-300'
}

/** Referenced-by chip hover: light up the referring pointer's field row and
 *  its owning card across the views. */
function onRefHover(loc: Loc | null) {
  hover.setField(loc)
  hover.setHover(loc, 'field-table')
}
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
        <template v-if="byteOffset !== null">
          <dt class="text-gray-500 dark:text-gray-400">
            offset
          </dt>
          <dd class="text-gray-700 dark:text-gray-300">
            +{{ byteOffset }}
          </dd>
        </template>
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
      <span class="text-xs text-gray-500 font-mono">at {{ formatLoc(node.loc) }}</span>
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
        @navigate="onNavigate"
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
              @navigate="onNavigate"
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
              :loc="targetOf(field.node)"
              :is-null="field.node.pointer?.isNull"
              @navigate="onNavigate"
            />
            <span v-else :class="valueClass(field.node)">{{ field.node.display }}</span>
          </div>
        </div>
      </template>
    </div>
    <div v-else class="rounded bg-gray-100 px-3 py-2 text-xs font-mono dark:bg-gray-800">
      <span class="text-[10px] text-gray-600">{{ node.typeLabel }}</span>
      <span class="ml-2" :class="valueClass(node)">{{ node.display }}</span>
    </div>

    <!-- Referenced by -->
    <div v-if="referencedBy.length > 0" class="mt-2 border-t border-gray-200 pt-2 dark:border-gray-700">
      <div class="mb-1 text-[10px] text-gray-500 tracking-wide uppercase">
        Referenced by
      </div>
      <div class="flex flex-wrap gap-1">
        <AddressLink
          v-for="ref in referencedBy"
          :key="ref.key"
          :loc="ref"
          class="text-xs"
          @navigate="onNavigate"
          @hover="onRefHover"
        />
      </div>
    </div>
  </div>
</template>
