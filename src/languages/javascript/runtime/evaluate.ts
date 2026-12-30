import type { Node as SyntaxNode } from 'web-tree-sitter'
import type { Completion, JsBinding, JsClassDef, JsContext, JsFieldTarget, JsFunctionDef, JsHeapObject, JsScope, JsValue } from './types'
import { parseFieldAnnotations, parseLayoutAnnotation } from '~/composables/vizAnnotations'
import { arrayIndex, arrayLength, arrayPop, arrayPush, getProp, setArrayLength, setElement } from './heap'
import { decodeEscape, identifierName } from './syntax'
import {
  bindingLoc,
  heapLoc,
  isRef,
  JsConstAssignError,
  JsInterpreterError,
  JsNotAFunctionError,
  JsReferenceError,
  JsTDZError,
  JsUnsupportedError,
  UNDEFINED,
} from './types'
import { applyBinary, applyUnary, formatLogArgs, isTruthy, jsToNumber, jsToString } from './values'

/**
 * Recursion guard — deep enough for teaching recursion (the deepest fixture,
 *  `sumTo(100)`, recurses ~100 frames), low enough that the guard fires and
 *  throws a `JsInterpreterError` (with a source line) BEFORE the host's native
 *  JS stack overflows in the generator-delegation chain. Empirically the
 *  native `RangeError` surfaced around ~489 interpreter frames under the test
 *  runner, so 200 leaves a comfortable margin while still allowing genuine
 *  deep recursion.
 */
const MAX_CALL_DEPTH = 200

/**
 * Friendly names for out-of-subset constructs, so errors NAME what was
 *  rejected instead of leaking a bare tree-sitter node type.
 */
const FRIENDLY: Record<string, string> = {
  arrow_function: 'arrow function',
  variable_declaration: 'var declaration (use let or const)',
  class: 'class',
  method_definition: 'class method',
  computed_property_name: 'computed property name',
  optional_chain: 'optional chaining',
  template_string: 'template string',
  try_statement: 'try/catch',
  throw_statement: 'throw statement',
  switch_statement: 'switch statement',
  spread_element: 'spread (...) element',
  rest_pattern: 'rest parameter',
  assignment_pattern: 'default parameter',
  object_pattern: 'destructuring pattern',
  array_pattern: 'destructuring pattern',
  await_expression: 'await',
  yield_expression: 'yield',
  regex: 'regular expression',
  for_in_statement: 'for-in / for-of loop',
  function_expression: 'function expression',
  ternary_pattern: 'ternary pattern',
  labeled_statement: 'labeled statement',
}

function friendly(node: SyntaxNode): string {
  return FRIENDLY[node.type] ?? node.type
}

function setCurrentNode(context: JsContext, node: SyntaxNode): void {
  const frame = currentFrame(context)
  context.currentNode = node
  context.statementAccesses = frame.pendingAccesses
  frame.pendingAccesses = []
}

function recordRead(context: JsContext, node: SyntaxNode, target: JsFieldTarget) {
  currentFrame(context).pendingAccesses.push({ kind: 'read', target, node })
  context.stepReads.push(target)
}

function recordWrite(context: JsContext, node: SyntaxNode, target: JsFieldTarget) {
  currentFrame(context).pendingAccesses.push({ kind: 'write', target, node })
  context.emit({ kind: 'write', target })
}

/**
 * A `@viz-layout` hint from the comment sitting IMMEDIATELY above `node`, or
 * null. tree-sitter emits comments as siblings, so the annotation must be the
 * declaration's direct previous sibling — anything else (a preceding statement)
 * means no hint. Mirrors cpp's `recordVarLayout` single-step check.
 */
function precedingLayoutHint(node: SyntaxNode) {
  const prev = node.previousSibling
  return prev?.type === 'comment' ? parseLayoutAnnotation(prev.text) : null
}

// ── Environment ───────────────────────────────────────────────────

function currentFrame(context: JsContext) {
  return context.frames[context.frames.length - 1]
}

function innermostScope(context: JsContext): JsScope {
  const frame = currentFrame(context)
  return frame.scopes[frame.scopes.length - 1]
}

interface ResolvedBinding {
  binding: JsBinding
  /** Frame that OWNS the binding — its `f<frameId>:<name>` loc for events. */
  frameId: number
}

/**
 * Resolve `name` under the flat teaching scope model: current frame's scopes
 * (innermost→outermost), then the shared GLOBAL environment — never the
 * caller's scopes, including blocks entered by the module frame. A callee
 * therefore sees its own locals + globals but not the caller's locals.
 * Carries the owning frame's id so read/write events can mint the binding loc.
 */
function resolveName(context: JsContext, node: SyntaxNode, name = identifierName(node)): ResolvedBinding | { classDefinition: JsClassDef | null } | { fn: JsFunctionDef } | null {
  const top = currentFrame(context)
  const scopes = top.scopes.map(scope => ({ scope, frameId: top.frameId })).reverse()
  if (top !== context.frames[0])
    scopes.push({ scope: context.globals, frameId: context.frames[0].frameId })
  for (const { scope, frameId } of scopes) {
    if (scope === context.globals && top.enclosingNames?.has(name))
      throw new JsUnsupportedError(`closure over '${name}'`, node)
    const b = scope.get(name)
    if (b)
      return { binding: b, frameId }
    if (scope.classes?.has(name))
      return { classDefinition: scope.classes.get(name)! }
    const fn = scope.functions?.get(name)
    if (fn)
      return { fn }
  }
  return null
}

// Tree-sitter gives undefined its own token, even as a parameter. At a
// write or call site only a shadowing declaration can supply a target.
function isBindingName(node: SyntaxNode, context?: JsContext): boolean {
  return node.type === 'identifier' || (node.type === 'undefined' && (!context || !!resolveName(context, node)))
}

function resolveBinding(context: JsContext, name: string, node: SyntaxNode): ResolvedBinding | null {
  const resolved = resolveName(context, node, name)
  if (resolved && 'fn' in resolved)
    throw new JsUnsupportedError('function values', node)
  if (resolved && 'classDefinition' in resolved) {
    if (!resolved.classDefinition)
      throw new JsTDZError(name, node)
    throw new JsUnsupportedError('class values (use new with a class name)', node)
  }
  return resolved
}

/**
 * Read a binding by name: resolve, enforce TDZ, and — when the value is an
 * object ref — record a `ref` event from the binding's loc (`f<frameId>:<name>`)
 * to the referenced object (`#id`). Shared by the plain identifier read and
 * object-literal shorthand (`{ x }` desugars to `{ x: x }`).
 */
function readBinding(context: JsContext, name: string, node: SyntaxNode): JsValue {
  const r = resolveBinding(context, name, node)
  if (!r && name === 'undefined')
    return UNDEFINED
  if (!r)
    throw new JsReferenceError(name, node)
  if (!r.binding.initialized)
    throw new JsTDZError(name, node)
  const value = r.binding.value
  const from = bindingField(name, r)
  recordRead(context, node, from)
  if (isRef(value))
    context.emit({ kind: 'ref', from, to: heapLoc(value.ref) })
  return value
}

/** Path element for a heap prop: numeric for array indices, string otherwise. */
function propPathElement(obj: JsHeapObject, key: string): string | number {
  return obj.kind === 'array' ? arrayIndex(key) ?? key : key
}

function readProperty(context: JsContext, node: SyntaxNode, receiver: JsValue, key: string, value: JsValue): void {
  if (!isRef(receiver))
    return
  const from = propertyField(context.heap.get(receiver.ref)!, key)
  recordRead(context, node.childForFieldName('property') ?? node, from)
  if (isRef(value))
    context.emit({ kind: 'ref', from, to: heapLoc(value.ref) })
}

function declaratorName(decl: SyntaxNode): SyntaxNode {
  const name = decl.childForFieldName('name')!
  if (!isBindingName(name))
    throw new JsUnsupportedError(friendly(name), name)
  return name
}

/**
 * Hoist a block's `let`/`const` (as uninitialized → TDZ) and register its
 * function declarations (callable before their definition line, JS-style).
 * Runs once when a scope is entered, over the block's direct children.
 */
function hoistScope(context: JsContext, scope: JsScope, statements: SyntaxNode[]): void {
  for (const stmt of statements) {
    if (stmt.type === 'lexical_declaration') {
      const kind = stmt.childForFieldName('kind')?.text === 'const' ? 'const' : 'let'
      for (const decl of stmt.namedChildren) {
        if (decl.type !== 'variable_declarator')
          continue
        const declaration = declaratorName(decl)
        const name = identifierName(declaration)
        if (scope.has(name))
          throw new JsInterpreterError(`SyntaxError: Identifier '${name}' has already been declared`, declaration)
        if (kind === 'const' && !decl.childForFieldName('value'))
          throw new JsInterpreterError('SyntaxError: Missing initializer in const declaration', declaration)
        scope.set(name, { kind, value: UNDEFINED, initialized: false, loc: bindingLoc(currentFrame(context).frameId, name, scope.blockId), declaration })
      }
    }
    else if (stmt.type === 'function_declaration') {
      registerFunction(scope, stmt)
    }
    else if (stmt.type === 'class_declaration') {
      scope.classes ??= new Map()
      scope.classes.set(identifierName(stmt.childForFieldName('name')!), null)
    }
  }
  if (scope.functions && scope !== context.globals) {
    const names = enclosingNames(context)
    for (const fn of scope.functions.values())
      fn.enclosingNames = names
  }
}

// Record names after hoisting, including declarations later in the block.
// A nested call may shadow them with its own parameters and locals.
function enclosingNames(context: JsContext) {
  const frame = currentFrame(context)
  const names = new Set(frame.enclosingNames)
  for (const scope of frame.scopes) {
    if (scope === context.globals)
      continue
    for (const name of scope.keys()) names.add(name)
    for (const name of scope.classes?.keys() ?? []) names.add(name)
    for (const name of scope.functions?.keys() ?? []) names.add(name)
  }
  return names
}

function registerFunction(scope: JsScope, node: SyntaxNode): void {
  const name = identifierName(node.childForFieldName('name')!)
  const params = node.childForFieldName('parameters')!.namedChildren.filter(p => p.type !== 'comment')
  for (const p of params) {
    if (!isBindingName(p))
      throw new JsUnsupportedError(friendly(p), p)
  }
  scope.functions ??= new Map()
  scope.functions.set(name, { name, params, body: node.childForFieldName('body')! })
}

// ── Literals ──────────────────────────────────────────────────────

function parseNumberLiteral(node: SyntaxNode): number {
  const raw = node.text
  if (raw.endsWith('n'))
    throw new JsUnsupportedError('BigInt literal', node)
  if (/^0[0-7]+$/.test(raw))
    throw new JsUnsupportedError('legacy octal literal (use 0o instead)', node)
  return Number(raw.replaceAll('_', ''))
}

const ESCAPES: Record<string, string> = {
  '\\n': '\n',
  '\\t': '\t',
  '\\r': '\r',
  '\\\\': '\\',
  '\\\'': '\'',
  '\\"': '"',
  '\\`': '`',
  '\\0': '\0',
  '\\b': '\b',
  '\\f': '\f',
  '\\v': '\v',
}

function parseEscape(node: SyntaxNode): string {
  const raw = node.text
  if (/^\\(?:[1-9]|0\d)/.test(raw) || (raw === '\\0' && /^\d/.test(node.nextSibling?.text ?? '')))
    throw new JsUnsupportedError('legacy decimal or octal escape', node)
  if (/^\\[\r\n\u2028\u2029]/.test(raw))
    return ''
  if (raw.startsWith('\\x') || raw.startsWith('\\u'))
    return decodeEscape(raw, node)
  return ESCAPES[raw] ?? raw.slice(1)
}

function parseStringLiteral(node: SyntaxNode): string {
  let out = ''
  for (const child of node.namedChildren) {
    if (child.type === 'string_fragment')
      out += child.text
    else if (child.type === 'escape_sequence')
      out += parseEscape(child)
  }
  return out
}

// ── lvalue ────────────────────────────────────────────────────────

type LValue
  = | { kind: 'binding', name: string, binding: JsBinding, frameId: number }
    | { kind: 'missing', name: string }
    | { kind: 'prop', receiver: JsValue, key: JsValue }

// A nested call on the right may drop the last binding to either the
// receiver or a computed key. Both must survive until the store.
function lvalueRoots(target: LValue): JsValue[] {
  return target.kind === 'prop' ? [target.receiver, target.key] : []
}

function propKeyOf(index: JsValue, heap: JsContext['heap']): string {
  if (typeof index === 'number')
    return String(index)
  if (typeof index === 'string')
    return index
  return jsToString(index, heap)
}

function accessTarget(node: SyntaxNode, field: 'object' | 'function'): SyntaxNode {
  const target = node.childForFieldName(field)!
  // Calls inspect the callee directly, so check both obj?.m() and obj.m?.().
  const chain = node.childForFieldName('optional_chain')
    ?? (field === 'function' && target.childForFieldName('optional_chain'))
  if (chain)
    throw new JsUnsupportedError(friendly(chain), chain)
  return target
}

function ungroup(node: SyntaxNode): SyntaxNode {
  let inner = node
  while (inner.type === 'parenthesized_expression')
    inner = inner.namedChildren.find(child => child.type !== 'comment')!
  return inner
}

// Capture the reference once. A plain assignment can fail at the store,
// while an update must read the current value before evaluating its RHS.
function* resolveLValue(node: SyntaxNode, context: JsContext): Generator<void, LValue> {
  if (isBindingName(node, context)) {
    const name = identifierName(node)
    const r = resolveBinding(context, name, node)
    if (!r)
      return { kind: 'missing', name }
    return { kind: 'binding', name, binding: r.binding, frameId: r.frameId }
  }
  switch (node.type) {
    case 'member_expression': {
      const objectNode = accessTarget(node, 'object')
      const property = identifierName(node.childForFieldName('property')!)
      const target = yield* evalExpr(objectNode, context)
      return { kind: 'prop', receiver: target, key: property }
    }
    case 'subscript_expression': {
      const objectNode = accessTarget(node, 'object')
      const target = yield* evalExpr(objectNode, context)
      // `target` is airborne while the index expression evaluates (it may
      // yield): root a fresh receiver (`makeArr()[g()] = 1`) until the index lands.
      context.pendingRoots.push([target])
      const indexValue = yield* evalExpr(node.childForFieldName('index')!, context)
      context.pendingRoots.pop()
      return { kind: 'prop', receiver: target, key: indexValue }
    }
    default:
      throw new JsUnsupportedError(`assignment target ${friendly(node)}`, node)
  }
}

/**
 * Narrow an assignment target's object to a live heap object, or throw the
 *  matching TypeError (writing a property of null/undefined/primitive).
 */
function expectObject(v: JsValue, node: SyntaxNode, label: string, context: JsContext) {
  if (typeof v === 'object' && v !== null && 'ref' in v)
    return context.heap.get(v.ref)!
  if (v === null || (typeof v === 'object' && 'undefined' in v))
    throw new JsInterpreterError(`Cannot set properties of ${v === null ? 'null' : 'undefined'} (setting '${label}')`, node, 'type')
  throw new JsInterpreterError(`Cannot create property '${label}' on ${typeof v}`, node, 'type')
}

function bindingField(name: string, target: ResolvedBinding): JsFieldTarget {
  return { kind: 'field', loc: target.binding.loc ?? bindingLoc(target.frameId, name), path: [] }
}

function propertyField(obj: JsHeapObject, key: string): JsFieldTarget {
  return { kind: 'field', loc: heapLoc(obj.id), path: [propPathElement(obj, key)] }
}

function writeLValue(target: LValue, value: JsValue, node: SyntaxNode, context: JsContext): void {
  if (target.kind === 'missing')
    throw new JsReferenceError(target.name, node)
  if (target.kind === 'binding') {
    if (!target.binding.initialized)
      throw new JsTDZError(target.name, node)
    if (target.binding.kind === 'const')
      throw new JsConstAssignError(target.name, node)
    target.binding.value = value
    recordWrite(context, node, bindingField(target.name, target))
    return
  }
  const key = propKeyOf(target.key, context.heap)
  const obj = expectObject(target.receiver, node, key, context)
  const index = obj.kind === 'array' ? arrayIndex(key) : null
  if (obj.kind === 'array' && key === 'length') {
    const length = jsToNumber(value)
    if (!Number.isInteger(length) || length < 0 || length > 0xFFFFFFFF)
      throw new JsInterpreterError('Invalid array length', node)
    setArrayLength(obj, length)
  }
  else if (index !== null) {
    setElement(obj, index, value)
  }
  else {
    obj.props.set(key, value)
  }
  recordWrite(context, node.childForFieldName('property') ?? node, propertyField(obj, key))
}

function readLValue(target: LValue, node: SyntaxNode, context: JsContext): JsValue {
  if (target.kind === 'missing')
    throw new JsReferenceError(target.name, node)
  if (target.kind === 'binding') {
    if (!target.binding.initialized)
      throw new JsTDZError(target.name, node)
    recordRead(context, node, bindingField(target.name, target))
    return target.binding.value
  }
  const key = propKeyOf(target.key, context.heap)
  if (isRef(target.receiver)) {
    const obj = context.heap.get(target.receiver.ref)!
    recordRead(context, node.childForFieldName('property') ?? node, propertyField(obj, key))
    return getProp(obj, key)
  }
  return readMember(target.receiver, key, node, context.heap)
}

// ── Expression evaluation ─────────────────────────────────────────

function* evalExpr(node: SyntaxNode, context: JsContext): Generator<void, JsValue> {
  const heap = context.heap
  switch (node.type) {
    case 'this':
      return readBinding(context, 'this', node)
    case 'new_expression':
      return yield* constructInstance(node, context)

    case 'number':
      return parseNumberLiteral(node)
    case 'string':
      return parseStringLiteral(node)
    case 'true':
      return true
    case 'false':
      return false
    case 'null':
      return null
    case 'undefined':
    case 'identifier':
      return readBinding(context, identifierName(node), node)
    case 'parenthesized_expression':
      return yield* evalExpr(ungroup(node), context)
    case 'binary_expression': {
      const op = node.childForFieldName('operator')!.text
      if (op === '&&') {
        const lhs = yield* evalExpr(node.childForFieldName('left')!, context)
        return isTruthy(lhs) ? yield* evalExpr(node.childForFieldName('right')!, context) : lhs
      }
      if (op === '||') {
        const lhs = yield* evalExpr(node.childForFieldName('left')!, context)
        return isTruthy(lhs) ? lhs : yield* evalExpr(node.childForFieldName('right')!, context)
      }
      if (op === '==' || op === '!=')
        throw new JsUnsupportedError(`${op} operator (use ${op === '==' ? '===' : '!=='} for strict equality)`, node)
      if (op === '&' || op === '|' || op === '^' || op === '<<' || op === '>>' || op === '>>>' || op === '??')
        throw new JsUnsupportedError(`${op} operator`, node)
      const lhs = yield* evalExpr(node.childForFieldName('left')!, context)
      // `lhs` is airborne while the RHS evaluates; if the RHS contains a call it
      // yields, so root a fresh-object LHS (`makeObj() + g()`) until the op runs.
      // (&& / || are handled above and always DISCARD the airborne operand, so
      // they need no rooting.)
      context.pendingRoots.push([lhs])
      const rhs = yield* evalExpr(node.childForFieldName('right')!, context)
      context.pendingRoots.pop()
      return applyBinary(op, lhs, rhs, heap)
    }
    case 'unary_expression': {
      const op = node.childForFieldName('operator')!.text
      if (op !== '-' && op !== '+' && op !== '!')
        throw new JsUnsupportedError(`${op} operator`, node)
      const val = yield* evalExpr(node.childForFieldName('argument')!, context)
      return applyUnary(op, val)
    }
    case 'update_expression': {
      const argNode = ungroup(node.childForFieldName('argument')!)
      const op = node.childForFieldName('operator')!.text
      const isPostfix = node.firstChild!.isNamed
      const target = yield* resolveLValue(argNode, context)
      const old = jsToNumber(readLValue(target, argNode, context))
      const next = op === '++' ? old + 1 : old - 1
      writeLValue(target, next, argNode, context)
      return isPostfix ? old : next
    }
    case 'ternary_expression': {
      const cond = yield* evalExpr(node.childForFieldName('condition')!, context)
      const branch = isTruthy(cond)
        ? node.childForFieldName('consequence')!
        : node.childForFieldName('alternative')!
      return yield* evalExpr(branch, context)
    }
    case 'assignment_expression': {
      const left = ungroup(node.childForFieldName('left')!)
      const target = yield* resolveLValue(left, context)
      context.pendingRoots.push(lvalueRoots(target))
      const value = yield* evalExpr(node.childForFieldName('right')!, context)
      context.pendingRoots.pop()
      writeLValue(target, value, left, context)
      return value
    }
    case 'augmented_assignment_expression': {
      const op = node.childForFieldName('operator')!.text
      const base = op.slice(0, -1)
      if (base !== '+' && base !== '-' && base !== '*' && base !== '/' && base !== '%')
        throw new JsUnsupportedError(`${op} operator`, node)
      const left = ungroup(node.childForFieldName('left')!)
      const target = yield* resolveLValue(left, context)
      const current = readLValue(target, left, context)
      // The operator also needs the previous value after the RHS returns.
      context.pendingRoots.push([...lvalueRoots(target), current])
      const rhs = yield* evalExpr(node.childForFieldName('right')!, context)
      context.pendingRoots.pop()
      const result = applyBinary(base, current, rhs, heap)
      writeLValue(target, result, left, context)
      return result
    }
    case 'object': {
      const obj = heap.alloc('object')
      const self: JsValue = { ref: obj.id }
      // Root the object under construction: a nested property value may yield
      // (`{ x: makeObj() }`), and until this literal is bound it is reachable
      // from no root. Rooting it also protects the props already set (they trace
      // from it), so a partly-built graph survives a mid-construction yield.
      context.pendingRoots.push([self])
      // A `/** @arrow-… */` comment preceding a property stamps a per-property
      // hint on THIS heap object (the JS analog of cpp's struct-field JSDoc).
      // tree-sitter emits comments as extra namedChildren interleaved before the
      // property they precede, so track the most recent one and bind it to the
      // next property, clearing it after every non-comment child (a comment
      // followed by no property — trailing — binds to nothing).
      let lastComment: string | undefined
      const applyHint = (key: string): void => {
        if (lastComment === undefined)
          return
        const meta = parseFieldAnnotations(lastComment)
        if (meta) {
          if (!obj.fieldHints)
            obj.fieldHints = new Map()
          obj.fieldHints.set(key, meta)
        }
      }
      for (const prop of node.namedChildren) {
        if (prop.type === 'comment') {
          lastComment = prop.text
          continue
        }
        if (prop.type === 'pair') {
          const keyNode = prop.childForFieldName('key')!
          if (keyNode.type === 'computed_property_name') {
            context.pendingRoots.pop()
            throw new JsUnsupportedError(friendly(keyNode), keyNode)
          }
          const key = keyNode.type === 'string'
            ? parseStringLiteral(keyNode)
            : keyNode.type === 'number' ? String(parseNumberLiteral(keyNode)) : identifierName(keyNode)
          const value = yield* evalExpr(prop.childForFieldName('value')!, context)
          obj.props.set(key, value)
          applyHint(key)
        }
        else if (prop.type === 'shorthand_property_identifier') {
          // `{ x }` desugars to `{ x: x }`: read the binding named x (TDZ /
          // reference checks + ref-read event via readBinding) and store it.
          const name = identifierName(prop)
          obj.props.set(name, readBinding(context, name, prop))
          applyHint(name)
        }
        else {
          context.pendingRoots.pop()
          throw new JsUnsupportedError(`object ${friendly(prop)}`, prop)
        }
        lastComment = undefined
      }
      context.pendingRoots.pop()
      return self
    }
    case 'array': {
      const arr = heap.alloc('array')
      const self: JsValue = { ref: arr.id }
      // Root the array under construction — same reasoning as the object case:
      // an element expression may yield (`[{ v: 1 }, g()]`) with the array (and
      // its earlier elements) reachable from no binding yet.
      context.pendingRoots.push([self])
      let i = 0
      for (const el of node.children) {
        if (el.type === ',') {
          i++
          continue
        }
        if (!el.isNamed || el.type === 'comment')
          continue
        if (el.type === 'spread_element') {
          context.pendingRoots.pop()
          throw new JsUnsupportedError('spread (...) element', el)
        }
        setElement(arr, i, yield* evalExpr(el, context))
      }
      // Commas advance the index even when the corresponding slot is empty.
      if (i > arrayLength(arr))
        setArrayLength(arr, i)
      context.pendingRoots.pop()
      return self
    }
    case 'member_expression': {
      const objectNode = accessTarget(node, 'object')
      const property = identifierName(node.childForFieldName('property')!)
      const target = yield* evalExpr(objectNode, context)
      const value = readMember(target, property, node, heap)
      readProperty(context, node, target, property, value)
      return value
    }
    case 'subscript_expression': {
      const target = yield* evalExpr(accessTarget(node, 'object'), context)
      // `target` is airborne while the index evaluates (it may yield); root a
      // fresh receiver (`makeArr()[g()]`) so the read below sees a live object.
      context.pendingRoots.push([target])
      const index = yield* evalExpr(node.childForFieldName('index')!, context)
      context.pendingRoots.pop()
      const key = propKeyOf(index, heap)
      const value = readMember(target, key, node, heap)
      readProperty(context, node, target, key, value)
      return value
    }
    case 'call_expression':
      return yield* evalCall(node, context)
    default:
      throw new JsUnsupportedError(friendly(node), node)
  }
}

function readMember(target: JsValue, property: string, node: SyntaxNode, heap: JsContext['heap']): JsValue {
  if (typeof target === 'object' && target !== null && 'ref' in target) {
    const obj = heap.get(target.ref)!
    if (obj.kind === 'array' && property === 'length')
      return arrayLength(obj)
    return getProp(obj, property)
  }
  if (typeof target === 'string') {
    if (property === 'length')
      return target.length
    const index = arrayIndex(property)
    return index !== null && index < target.length ? target[index] : UNDEFINED
  }
  if (target === null || (typeof target === 'object' && 'undefined' in target))
    throw new JsInterpreterError(`Cannot read properties of ${target === null ? 'null' : 'undefined'} (reading '${property}')`, node, 'type')
  return UNDEFINED // number/boolean → no own props in the subset
}

// ── Calls ─────────────────────────────────────────────────────────

// Keep the resolved receiver, callee and earlier arguments live while a
// later argument may suspend evaluation inside a nested call.
function* appendArguments(nodes: SyntaxNode[], context: JsContext, roots: JsValue[]) {
  context.pendingRoots.push(roots)
  for (const arg of nodes)
    roots.push(yield* evalExpr(arg, context))
  context.pendingRoots.pop()
}

function bindParameters(scope: JsScope, frameId: number, params: SyntaxNode[], args: JsValue[]): void {
  params.forEach((param, i) => {
    const name = identifierName(param)
    const value = i < args.length ? args[i] : UNDEFINED
    scope.set(name, { kind: 'let', value, initialized: true, loc: bindingLoc(frameId, name), declaration: param })
  })
}

function* evalCall(node: SyntaxNode, context: JsContext): Generator<void, JsValue> {
  const funcNode = accessTarget(node, 'function')
  const argNodes = node.childForFieldName('arguments')!.namedChildren.filter(arg => arg.type !== 'comment')

  if (funcNode.type === 'member_expression') {
    const objectNode = funcNode.childForFieldName('object')!
    const method = identifierName(funcNode.childForFieldName('property')!)
    // console.log — `console` is not a variable, so special-case before eval.
    if (objectNode.type === 'identifier' && identifierName(objectNode) === 'console' && !resolveName(context, objectNode)) {
      if (method !== 'log')
        throw new JsUnsupportedError(`console.${method}`, node)
      const args: JsValue[] = []
      yield* appendArguments(argNodes, context, args)
      const line = `${formatLogArgs(args, context.heap)}\n`
      context.stdout += line
      context.emit({ kind: 'stdout', text: line })
      return UNDEFINED
    }
    // Array methods: only .push / .pop are in the subset.
    const receiver = yield* evalExpr(objectNode, context)
    const obj = isRef(receiver) ? context.heap.get(receiver.ref) : undefined
    // Resolve before evaluating arguments. An own field, even undefined,
    // shadows the built-in, but a failed property read stops the call here.
    if (!obj || obj.props.has(method)) {
      const callee = readMember(receiver, method, funcNode, context.heap)
      readProperty(context, funcNode, receiver, method, callee)
      yield* appendArguments(argNodes, context, [receiver, callee])
      throw new JsNotAFunctionError(`${objectNode.text}.${method}`, node)
    }
    if (obj.kind === 'array' && (method === 'push' || method === 'pop')) {
      const roots: JsValue[] = [receiver]
      yield* appendArguments(argNodes, context, roots)
      const operand = funcNode.childForFieldName('property')!
      const loc = heapLoc(obj.id)
      if (method === 'push') {
        if (arrayLength(obj) + roots.length - 1 > 0xFFFFFFFF)
          throw new JsInterpreterError('Invalid array length', node)
        for (let i = 1; i < roots.length; i++) {
          const value = roots[i]
          const target: JsFieldTarget = { kind: 'field', loc, path: [arrayLength(obj)] }
          arrayPush(obj, value)
          recordWrite(context, operand, target)
          if (isRef(value))
            context.emit({ kind: 'ref', from: target, to: heapLoc(value.ref) })
        }
        return arrayLength(obj)
      }
      const len = arrayLength(obj)
      if (len > 0) {
        const target: JsFieldTarget = { kind: 'field', loc, path: [len - 1] }
        recordRead(context, operand, target)
        recordWrite(context, operand, target)
      }
      return arrayPop(obj)
    }
    throw new JsUnsupportedError(
      obj.kind === 'array'
        ? `array method .${method} (only .push and .pop are supported)`
        : `method .${method}`,
      node,
    )
  }

  if (!isBindingName(funcNode, context))
    throw new JsUnsupportedError(`call of ${friendly(funcNode)}`, node)

  const name = identifierName(funcNode)
  const resolved = resolveName(context, funcNode, name)
  if (!resolved)
    throw new JsReferenceError(name, node)
  if (!('fn' in resolved)) {
    if ('classDefinition' in resolved && !resolved.classDefinition)
      throw new JsTDZError(name, node)
    const roots = 'binding' in resolved ? [readBinding(context, name, funcNode)] : []
    yield* appendArguments(argNodes, context, roots)
    throw new JsNotAFunctionError(name, node)
  }
  const { fn } = resolved

  if (context.frames.length >= MAX_CALL_DEPTH)
    throw new JsInterpreterError('Maximum call stack size exceeded', node, 'runtime')

  // Evaluate arguments in the caller's scope before binding the parameters.
  const argVals: JsValue[] = []
  yield* appendArguments(argNodes, context, argVals)

  const paramScope: JsScope = new Map()
  paramScope.source = fn.body.parent ?? undefined
  // Only nested functions need a local name for recursion. Rebinding a
  // global here would make calls from its helpers look like captures.
  if (context.globals.functions?.get(name) !== fn)
    paramScope.functions = new Map([[name, fn]])
  bindParameters(paramScope, context.nextFrameId, fn.params, argVals)

  context.frames.push({ frameId: context.nextFrameId++, name, scopes: [paramScope], enclosingNames: fn.enclosingNames, pendingAccesses: [] })
  const completion = yield* execBlock(fn.body, context)
  context.frames.pop()
  return completion?.type === 'return' ? completion.value : UNDEFINED
}

/** Construct one class instance; this stays rooted throughout yielding field writes. */
function* constructInstance(node: SyntaxNode, context: JsContext): Generator<void, JsValue> {
  const nameNode = node.childForFieldName('constructor')!
  if (!isBindingName(nameNode, context))
    throw new JsUnsupportedError(`new ${nameNode.text}`, node)
  const name = identifierName(nameNode)
  const resolved = resolveName(context, nameNode, name)
  if (!resolved)
    throw new JsReferenceError(name, node)
  const argNodes = node.childForFieldName('arguments')?.namedChildren.filter(arg => arg.type !== 'comment') ?? []
  if (!('classDefinition' in resolved)) {
    // Read the constructor first, but evaluate arguments before the type check.
    if ('binding' in resolved) {
      const value = readBinding(context, name, nameNode)
      yield* appendArguments(argNodes, context, [value])
    }
    throw new JsInterpreterError(`${name} is not a constructor`, node, 'type')
  }
  const definition = resolved.classDefinition
  if (!definition)
    throw new JsTDZError(name, node)
  if (context.frames.length >= MAX_CALL_DEPTH)
    throw new JsInterpreterError('Maximum call stack size exceeded', node)
  const ctor = definition.constructor
  const params = ctor?.childForFieldName('parameters')?.namedChildren.filter(p => p.type !== 'comment') ?? []
  for (const param of params) {
    if (!isBindingName(param))
      throw new JsUnsupportedError(friendly(param), param)
  }
  const roots: JsValue[] = []
  yield* appendArguments(argNodes, context, roots)
  const object = context.heap.alloc('object')
  object.className = definition.name
  const self = { ref: object.id }
  if (!ctor)
    return self
  const frameId = context.nextFrameId++
  const scope: JsScope = new Map()
  scope.source = ctor
  bindParameters(scope, frameId, params, roots)
  scope.set('this', { kind: 'const', value: self, initialized: true, loc: bindingLoc(frameId, 'this'), declaration: ctor })
  context.frames.push({ frameId, name: `${definition.name}.constructor`, scopes: [scope], enclosingNames: definition.enclosingNames, pendingAccesses: [] })
  const completion = yield* execBlock(ctor.childForFieldName('body')!, context)
  context.frames.pop()
  return completion?.type === 'return' && isRef(completion.value) ? completion.value : self
}

// ── Statement execution ───────────────────────────────────────────

// Tree-sitter can attach a following '(', '[', '+' or '-' expression across
// a line terminator. JavaScript ends the return at the keyword in that case.
function returnParts(node: SyntaxNode) {
  const expr = node.namedChildren.find(child => child.type !== 'comment')
  if (expr && /[\n\r\u2028\u2029]/.test(node.text.slice(0, expr.startIndex - node.startIndex)))
    return { statement: node.firstChild!, following: expr }
  return { statement: node, expr }
}

// An unbraced body can end in a bare return. If control falls through the
// enclosing statement, the expression on the next line still runs once.
function followingReturnExpression(statement: SyntaxNode) {
  let tail = statement
  while (['if_statement', 'else_clause', 'while_statement', 'for_statement'].includes(tail.type))
    tail = tail.lastNamedChild!
  return tail.type === 'return_statement' ? returnParts(tail).following : undefined
}

function* execBlock(node: SyntaxNode, context: JsContext): Generator<void, Completion> {
  const frame = currentFrame(context)
  const scope: JsScope = new Map()
  scope.source = node
  if (node.parent?.type !== 'function_declaration' && node.parent?.type !== 'method_definition')
    scope.blockId = context.nextScopeId++
  frame.scopes.push(scope)
  hoistScope(context, scope, node.namedChildren)
  let completion: Completion
  for (const stmt of node.namedChildren) {
    completion = yield* execStmt(stmt, context)
    if (completion)
      break
    const following = followingReturnExpression(stmt)
    if (following) {
      yield* evalExpr(following, context)
      setCurrentNode(context, following)
      yield
    }
  }
  frame.scopes.pop()
  return completion
}

function* execStmt(node: SyntaxNode, context: JsContext): Generator<void, Completion> {
  switch (node.type) {
    case 'statement_block':
      return yield* execBlock(node, context)

    case 'lexical_declaration': {
      // A `@viz-layout` comment directly above the declaration stamps a layout
      // hint on an array initializer (mirrors the object-literal `@arrow-*`
      // stamping — see the `object` case). Parsed once for all declarators.
      const layoutHint = precedingLayoutHint(node)
      for (const decl of node.namedChildren) {
        if (decl.type !== 'variable_declarator')
          continue
        const declaration = declaratorName(decl)
        const name = identifierName(declaration)
        const binding = innermostScope(context).get(name)
        // Tree-sitter accepts unbraced declarations in a single-statement
        // body. They have no hoisted binding, even if the name already exists.
        if (binding?.declaration?.id !== declaration.id)
          throw new JsInterpreterError('SyntaxError: Use braces around this declaration', declaration)
        const valueNode = decl.childForFieldName('value')
        const value = valueNode ? yield* evalExpr(valueNode, context) : UNDEFINED
        binding.value = value
        binding.initialized = true
        // Stamp the hint onto the array's heap object (metadata, travelling with
        // its identity). The array is already rooted by this binding, and layout
        // touches no JsValue, so it is invisible to GC across the yield below. A
        // non-array carrier (object/scalar) is silently ignored.
        if (layoutHint && isRef(value)) {
          const obj = context.heap.get(value.ref)
          if (obj && obj.kind === 'array')
            obj.layout = layoutHint
        }
        recordWrite(context, declaration, { kind: 'field', loc: binding.loc ?? bindingLoc(currentFrame(context).frameId, name), path: [] })
      }
      setCurrentNode(context, node)
      yield
      return undefined
    }

    case 'expression_statement': {
      const inner = node.namedChildren.find(child => child.type !== 'comment')
      if (inner)
        yield* evalExpr(inner, context)
      setCurrentNode(context, node)
      yield
      return undefined
    }

    case 'if_statement': {
      const condNode = node.childForFieldName('condition')!
      const cond = yield* evalExpr(condNode, context)
      setCurrentNode(context, condNode)
      yield
      if (isTruthy(cond))
        return yield* execStmt(node.childForFieldName('consequence')!, context)
      const alt = node.childForFieldName('alternative')
      if (alt)
        return yield* execStmt(alt, context)
      return undefined
    }

    case 'else_clause':
      return yield* execStmt(node.namedChildren.find(child => child.type !== 'comment')!, context)

    case 'while_statement': {
      const condNode = node.childForFieldName('condition')!
      const body = node.childForFieldName('body')!
      while (true) {
        const cond = yield* evalExpr(condNode, context)
        setCurrentNode(context, condNode)
        yield
        if (!isTruthy(cond))
          break
        const c = yield* execStmt(body, context)
        if (c?.type === 'return')
          return c
        if (c?.type === 'break')
          break
        // 'continue' or normal → loop back to the condition
      }
      return undefined
    }

    case 'do_statement': {
      const condNode = node.childForFieldName('condition')!
      const body = node.childForFieldName('body')!
      while (true) {
        const c = yield* execStmt(body, context)
        if (c?.type === 'return')
          return c
        if (c?.type === 'break')
          break
        const cond = yield* evalExpr(condNode, context)
        setCurrentNode(context, condNode)
        yield
        if (!isTruthy(cond))
          break
      }
      return undefined
    }

    case 'for_statement':
      return yield* execFor(node, context)

    case 'class_declaration': {
      if (node.namedChildren.some(child => child.type === 'class_heritage'))
        throw new JsUnsupportedError('class inheritance', node)
      const members = node.childForFieldName('body')!.namedChildren.filter(child => child.type !== 'comment')
      const constructor = members.find(child => child.type === 'method_definition' && identifierName(child.childForFieldName('name')!) === 'constructor') ?? null
      if (members.some(child => child !== constructor))
        throw new JsUnsupportedError('class methods or fields (only constructors are supported)', node)
      if (constructor?.children.some(child => child.type === 'static'))
        throw new JsUnsupportedError('static class methods', constructor)
      const name = identifierName(node.childForFieldName('name')!)
      innermostScope(context).classes!.set(name, { name, constructor, enclosingNames: enclosingNames(context) })
      return undefined
    }

    case 'function_declaration':
      // Hoisted at scope entry; nothing to do when the declaration is reached.
      return undefined

    case 'return_statement': {
      const { statement, expr } = returnParts(node)
      const value = expr ? yield* evalExpr(expr, context) : UNDEFINED
      setCurrentNode(context, statement)
      const frame = currentFrame(context)
      frame.returnValue = value
      yield
      frame.returnValue = undefined
      return { type: 'return', value }
    }

    case 'break_statement':
      setCurrentNode(context, node)
      yield
      return { type: 'break' }

    case 'continue_statement':
      setCurrentNode(context, node)
      yield
      return { type: 'continue' }

    case 'empty_statement':
    case 'comment':
      return undefined

    default:
      throw new JsUnsupportedError(friendly(node), node)
  }
}

function* execFor(node: SyntaxNode, context: JsContext): Generator<void, Completion> {
  const frame = currentFrame(context)
  const loopScope: JsScope = new Map()
  loopScope.source = node
  loopScope.blockId = context.nextScopeId++
  frame.scopes.push(loopScope)
  const init = node.childForFieldName('initializer')
  const condNode = node.childForFieldName('condition')
  const update = node.childForFieldName('increment')
  const body = node.childForFieldName('body')!

  if (init?.isNamed && init.type !== 'empty_statement') {
    if (init.type === 'lexical_declaration') {
      hoistScope(context, loopScope, [init])
      yield* execStmt(init, context)
    }
    else {
      yield* evalExpr(init, context)
      setCurrentNode(context, init)
      yield
    }
  }

  let completion: Completion
  while (true) {
    if (condNode?.isNamed && condNode.type !== 'empty_statement') {
      const cond = yield* evalExpr(condNode, context)
      setCurrentNode(context, condNode)
      yield
      if (!isTruthy(cond))
        break
    }
    else {
      // Even for (;;) {} must return control to the stepper on each pass.
      setCurrentNode(context, node.firstChild!)
      yield
    }
    completion = yield* execStmt(body, context)
    if (completion?.type === 'return' || completion?.type === 'break')
      break
    if (update && update.isNamed) {
      yield* evalExpr(update, context)
      setCurrentNode(context, update)
      yield
    }
  }
  // As in execBlock, a throw leaves the live scopes available for inspection.
  frame.scopes.pop()
  return completion?.type === 'return' ? completion : undefined
}

// ── Program driver ────────────────────────────────────────────────

/** Iterate the program's top-level statements (global scope already hoisted). */
export function* runProgram(node: SyntaxNode, context: JsContext): Generator<void, void> {
  for (const stmt of node.namedChildren) {
    const c = yield* execStmt(stmt, context)
    if (c) // a stray top-level return/break/continue — stop cleanly
      break
  }
}

export { hoistScope }
