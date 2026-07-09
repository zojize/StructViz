import type { CppType } from '~/composables/interpreter/types'
import { computed } from 'vue'
import { useCppInternals } from '~/composables/adapters/cppInternals'
import { useActiveAdapter } from '~/composables/adapters/registry'
import { formatType } from '~/composables/interpreter/helpers'
import { layoutToType } from '~/composables/interpreter/layout'

export interface DataItem {
  address: number
  type: CppType
  label: string
  kind: 'int' | 'float' | 'char' | 'bool' | 'pointer' | 'struct' | 'array'
  /** True for caller-scope variables — drawn faded. */
  dimmed: boolean
  /** Variable name used for editor highlighting (only for stack variables). */
  varName: string | null
}

function classifyType(type: CppType): DataItem['kind'] {
  if (typeof type === 'string') {
    if (type === 'float' || type === 'double')
      return 'float'
    if (type === 'char')
      return 'char'
    if (type === 'bool')
      return 'bool'
    return 'int'
  }
  if (type.type === 'pointer')
    return 'pointer'
  if (type.type === 'array')
    return 'array'
  return 'struct'
}

/**
 * Assemble the list of standalone DS items (in-scope stack variables, caller-
 *  scope dimmed variables, plus live heap allocations). Sub-allocations
 *  (struct fields / array elements within a larger allocation) are filtered
 *  out — only top-level allocations get their own card.
 */
export function useDsItems() {
  // useCppInternals is the transitional escape hatch for cpp-specific state
  // (envStack, callStack, memory.space) that isn't part of the adapter
  // contract yet. Null only when the active language has no cpp interpreter.
  const internals = useCppInternals()
  const adapter = useActiveAdapter()

  /**
   * Addresses that are sub-allocations within a struct or array allocation
   *  — they don't get their own top-level cards.
   */
  const subCellAddresses = computed(() => {
    const sub = new Set<number>()
    // eslint-disable-next-line ts/no-unused-expressions
    adapter.value.version.value
    if (!internals)
      return sub
    for (const alloc of internals.context.memory.space.allocations.values()) {
      if (alloc.dead)
        continue
      if (alloc.layout.kind === 'struct' || alloc.layout.kind === 'array') {
        for (let i = 1; i < alloc.size; i++)
          sub.add(alloc.base + i)
      }
    }
    return sub
  })

  const standaloneItems = computed((): DataItem[] => {
    if (!internals)
      return []

    const items: DataItem[] = []
    const subCells = subCellAddresses.value
    const seen = new Set<number>()

    function addItem(name: string, address: number, type: CppType, dimmed: boolean, varName: string | null = null) {
      const alloc = adapter.value.query.findAllocation(address)
      if (!alloc || alloc.dead || seen.has(address))
        return
      if (subCells.has(address))
        return
      seen.add(address)
      items.push({
        address,
        type,
        label: name,
        kind: classifyType(type),
        dimmed,
        varName,
      })
    }

    for (let i = internals.context.envStack.length - 1; i >= 0; i--) {
      const env = internals.context.envStack[i]
      for (const [name, entry] of Object.entries(env))
        addItem(name, entry.address, entry.type, false, name)
    }

    for (let ci = internals.context.callStack.length - 1; ci >= 0; ci--) {
      const savedEnvs = internals.context.callStack[ci].env
      for (let i = savedEnvs.length - 1; i >= 0; i--) {
        const env = savedEnvs[i]
        for (const [name, entry] of Object.entries(env))
          addItem(name, entry.address, entry.type, true, name)
      }
    }

    // eslint-disable-next-line ts/no-unused-expressions
    adapter.value.version.value
    for (const alloc of internals.context.memory.space.allocations.values()) {
      if (alloc.dead || alloc.region !== 'heap')
        continue
      const type = layoutToType(alloc)
      addItem(formatType(type), alloc.base, type, false)
    }

    return items
  })

  return { standaloneItems }
}
