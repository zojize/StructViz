import type { Node as SyntaxNode } from 'web-tree-sitter'
import type { JsContext, JsFieldTarget, JsHeapObject, JsValue } from './types'
import { arrayIndex, getProp } from './heap'
import { heapLoc, isRef } from './types'

export function currentFrame(context: JsContext) {
  return context.frames[context.frames.length - 1]
}

export function recordRead(context: JsContext, node: SyntaxNode, target: JsFieldTarget) {
  currentFrame(context).pendingAccesses.push({ kind: 'read', target, node })
  context.stepReads.push(target)
}

export function recordWrite(context: JsContext, node: SyntaxNode, target: JsFieldTarget) {
  currentFrame(context).pendingAccesses.push({ kind: 'write', target, node })
  context.emit({ kind: 'write', target })
}

export function propertyField(obj: JsHeapObject, key: string): JsFieldTarget {
  const field = obj.kind === 'array' ? arrayIndex(key) ?? key : key
  return { kind: 'field', loc: heapLoc(obj.id), path: [field] }
}

/** Explicit property access and implicit conversion observe the same values and edges. */
export function readProperty(context: JsContext, node: SyntaxNode, obj: JsHeapObject, key: string): JsValue {
  const value = getProp(obj, key)
  const from = propertyField(obj, key)
  recordRead(context, node.type === 'member_expression' ? node.childForFieldName('property')! : node, from)
  if (isRef(value))
    context.emit({ kind: 'ref', from, to: heapLoc(value.ref) })
  return value
}
