import type { ValueNode } from '~/language-support/contract/values'

/** Keep the same readable palette in scope cards, the inspector and the graph. */
export function valueText(node: ValueNode) {
  if (node.pointer)
    return node.pointer.isNull ? 'text-rose-700 dark:text-rose-300' : 'text-green-800 dark:text-green-300'
  if (node.kind === 'string')
    return 'text-teal-800 dark:text-teal-300'
  if (node.kind === 'undefined')
    return 'text-slate-600 italic dark:text-slate-300'
  return 'text-orange-800 dark:text-orange-300'
}
