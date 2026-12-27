import type { Node as SyntaxNode } from 'web-tree-sitter'
import type { MemoryManager } from './memory'
import type { CppType, CppValue, EnvEntry, InterpreterContext } from './types'
import { processDeclaration, recordVarLayout, setEvaluate } from './declarations'
import { asserts, checksDefined, convertValue, decayArray, getGeneratorReturn, isTruthy, unwrapParentheses } from './helpers'
import { sizeOf } from './layout'
import { charLiteral, integerLiteral, stringLiteralAddress } from './literals'
import { coutOperands, formatCout, formatPrintf, isBuiltin, writeStdout } from './output'
import { InterpreterError, NULL_ADDRESS, NullPointerError, StackOverflowError, UnsupportedError, UseAfterFreeError } from './types'

const MAX_CALL_DEPTH = 128

// Division and stream insertion need the type of an otherwise untagged number.
// Report it during evaluation so an operand such as letters[i++] only runs once.
type ReportType = (type: CppType) => void

function isFloating(type?: CppType) {
  return type === 'float' || type === 'double'
}

function isPointerOperand(type?: CppType) {
  return typeof type === 'object' && (type.type === 'pointer' || type.type === 'array')
}

function numberType(text: string) {
  if (/^[-+]?0x/i.test(text) || !/[.e]/i.test(text))
    return 'int'
  return /f$/i.test(text) ? 'float' : 'double'
}

function numericResult(type: CppType, value: number): number {
  if (type === 'float')
    return Math.fround(value)
  // Integer zero loses its sign before any surrounding floating-point operation.
  return type === 'int' && value === 0 ? 0 : value
}

function allocatedType(node: SyntaxNode): CppType {
  const type = node.childForFieldName('type')!
  return type.type === 'primitive_type' ? type.text as CppType : { type: 'struct', name: type.text }
}

const arithmeticOps = ['+', '-', '*', '/', '%']

function promotedType(left?: CppType, right?: CppType): CppType {
  if (left === 'double' || right === 'double')
    return 'double'
  return left === 'float' || right === 'float' ? 'float' : 'int'
}

function conditionalType(left?: CppType, right?: CppType): CppType | undefined {
  const target = typeof left === 'object' ? left : right
  if (typeof target === 'object')
    return target.type === 'array' ? { type: 'pointer', to: target.of } : target
  return left === right ? left : promotedType(left, right)
}

// A skipped conditional arm can promote the result. Follow
// declared types only, without evaluating calls, indices or pointer values.
function unevaluatedType(node: SyntaxNode | null, context: InterpreterContext): CppType | undefined {
  if (!node)
    return
  const field = (name: string) => unevaluatedType(node.childForFieldName(name), context)
  switch (node.type) {
    case 'number_literal':
      return numberType(node.text)
    case 'char_literal':
      return 'char'
    case 'string_literal':
    case 'concatenated_string':
      return { type: 'pointer', to: 'char' }
    case 'true':
    case 'false':
      return 'bool'
    case 'identifier': {
      const name = node.text
      return (context.envStack.findLast(scope => name in scope)?.[name] ?? context.globalEnv[name])?.type
    }
    case 'call_expression':
      return context.functions[node.childForFieldName('function')!.text]?.returnType
    case 'new_expression':
      return { type: 'pointer', to: allocatedType(node) }
    case 'parenthesized_expression':
      return unevaluatedType(unwrapParentheses(node), context)
    case 'update_expression':
      return field('argument')
    case 'assignment_expression':
      return field('left')
    case 'unary_expression':
      return node.childForFieldName('operator')!.text === '!' ? 'bool' : promotedType(field('argument'))
    case 'binary_expression': {
      const op = node.childForFieldName('operator')!.text
      if (!arithmeticOps.includes(op))
        return ['&&', '||', '==', '!=', '<', '>', '<=', '>='].includes(op) ? 'bool' : 'int'
      const left = field('left')
      const right = field('right')
      if (isPointerOperand(left))
        return op === '-' && isPointerOperand(right) ? 'int' : left
      return isPointerOperand(right) ? right : promotedType(left, right)
    }
    case 'conditional_expression':
      return conditionalType(field('consequence'), field('alternative'))
    case 'field_expression': {
      const base = field('argument')
      const owner = typeof base === 'object' && base.type === 'pointer' ? base.to : base
      if (typeof owner === 'object' && owner.type === 'struct')
        return context.structs[owner.name]?.[node.childForFieldName('field')!.text]
      return
    }
    case 'pointer_expression':
    case 'subscript_expression': {
      const base = field('argument')
      if (base && node.childForFieldName('operator')?.text === '&')
        return { type: 'pointer', to: base }
      if (typeof base === 'object' && base.type === 'array')
        return base.of
      if (typeof base === 'object' && base.type === 'pointer')
        return base.to
    }
  }
}

function pointerAddress(value: CppValue | null) {
  if (value === null || value === 0)
    return NULL_ADDRESS
  if (typeof value === 'object' && value.type === 'pointer')
    return value.address
}

function eq(a: CppValue | null, b: CppValue | null): boolean {
  if (a === b)
    return true
  if (typeof a !== 'object' && typeof b !== 'object')
    return Number(a) === Number(b)
  const address = pointerAddress(a)
  return address !== undefined && address === pointerAddress(b)
}

// ── Operator tables ───────────────────────────────────────────────

const binaryOps: Record<
  string,
  (a: CppValue | null, b: CppValue | null) => CppValue
> = Object.fromEntries(([
  ['+', (a, b) => +a + +b],
  ['-', (a, b) => +a - +b],
  ['*', (a, b) => +a * +b],
  ['&', (a, b) => +a & +b],
  ['|', (a, b) => +a | +b],
  ['^', (a, b) => +a ^ +b],
  ['<<', (a, b) => +a << +b],
  ['>>', (a, b) => +a >> +b],
  ['<', (a, b) => a < b],
  ['>', (a, b) => a > b],
  ['<=', (a, b) => a <= b],
  ['>=', (a, b) => a >= b],
] satisfies [string, (a: CppValue, b: CppValue) => CppValue][])
  .map(([name, f]) =>
    [name, (a: CppValue | null, b: CppValue | null) => {
      a ??= 0
      b ??= 0
      return f(a, b)
    }])
  .toSpliced(0, 0, ['==', eq], ['!=', (a, b) => !eq(a, b)]),
)

function applyBinary(node: SyntaxNode, op: string, lhs: CppValue | null, rhs: CppValue | null, type: CppType): CppValue {
  const numeric = typeof lhs !== 'object' && typeof rhs !== 'object'
  // Convert both operands before comparison or arithmetic. A float operation
  // also rounds its result before an enclosing expression consumes it.
  if (numeric && type === 'float') {
    lhs = Math.fround(Number(lhs))
    rhs = Math.fround(Number(rhs))
  }
  if (op === '/' || op === '%') {
    const a = Number(lhs)
    const b = Number(rhs)
    const floating = isFloating(type)
    if (op === '%' && (!numeric || floating || !Number.isInteger(a) || !Number.isInteger(b)))
      throw new InterpreterError('Remainder requires integer operands', node)
    if (!numeric)
      throw new InterpreterError('Division requires numeric operands', node)
    if (!floating && b === 0)
      throw new InterpreterError(op === '/' ? 'Integer division by zero' : 'Integer remainder by zero', node)
    // Both operators require the quotient to fit in a signed 32-bit int.
    if (!floating && a === -0x80000000 && b === -1)
      throw new InterpreterError('Integer division overflow', node)
    const result = op === '/' ? a / b : a % b
    return numericResult(type, floating ? result : Math.trunc(result))
  }
  asserts(op in binaryOps, `Unsupported binary operator: ${op}`)
  const result = binaryOps[op](lhs, rhs)
  return typeof result === 'number' ? numericResult(type, result) : result
}

const unaryOps: Record<string, (a: number | boolean) => number> = {
  '+': a => +a,
  '-': a => -a,
  '~': a => ~a,
}

// ── Loop control flow ─────────────────────────────────────────────

class Break extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'Break'
  }
}

class Continue extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'Continue'
  }
}

// ── helpers ───────────────────────────────────────────────────────

function recordAccess(context: InterpreterContext, kind: 'read' | 'write', operand: SyntaxNode, address: number, type: CppType) {
  const trace = context.trace
  if (!trace)
    return
  const node = operand.childForFieldName('field') ?? operand
  // Decaying a char array obtains its address. Only a later string scan
  // or subscript reads characters, and it may start partway into the array.
  if (kind === 'read' && typeof type === 'object' && type.type === 'array' && type.of === 'char') {
    trace.statement.push({ kind, node, address, length: 0 })
    return
  }
  const length = sizeOf(type, name => context.structLayouts[name])
  const access = { kind, node, address, length }
  trace.statement.push(access)
  trace.step.push(access)
}

function readOperand(context: InterpreterContext, node: SyntaxNode, addr: number, type: CppType): CppValue {
  const value = readValue(context.memory, addr, type)
  recordAccess(context, 'read', node, addr, type)
  return value
}

/** End a block's lifetime on normal exits, break, continue and return. */
function leaveScope(context: InterpreterContext) {
  const scope = context.envStack.pop()!
  for (const { address } of Object.values(scope)) {
    const alloc = context.memory.findAllocation(address)
    if (alloc?.region === 'stack')
      alloc.dead = true
  }
}

/** Read a scalar or pointer value from memory at the given address+type. */
function readValue(mem: MemoryManager, addr: number, type: CppType): CppValue {
  if (typeof type === 'string') {
    return mem.readScalar(addr, type)
  }
  if (type.type === 'pointer') {
    const raw = mem.readScalar(addr, type) as number
    return { type: 'pointer', address: raw, pointee: type.to, pointeeConst: type.pointeeConst }
  }
  if (type.type === 'array') {
    // `type.size` is the declared length of this array dimension and `type.of` is
    // its element type — both come from the declaration, not the allocation, so they
    // are always correct even for inner rows of a multi-dimensional array.
    // Using `alloc.base` / `alloc.layout.length` would give the OUTER allocation's
    // values when `addr` points at an inner row (e.g. &a[1][0] for int a[3][4]).
    return { type: 'array', base: addr, length: type.size, elementType: type.of }
  }
  if (type.type === 'struct') {
    const alloc = mem.findAllocation(addr)
    asserts(alloc, `readValue: no allocation at ${addr}`)
    asserts(alloc.layout.kind === 'struct', `readValue: expected struct allocation at ${addr}`)
    return { type: 'struct', name: alloc.layout.structName, base: alloc.base }
  }
  asserts(false, `readValue: unsupported type ${JSON.stringify(type)}`)
}

// A pointer can be one past the array or point at the first byte of a
// whole struct or row. Only its pointee type determines the element size.
function pointerStride(context: InterpreterContext, pointee: CppType): number {
  return sizeOf(pointee, name => context.structLayouts[name]) || 1
}

function elementOffset(value: CppValue | null, node: SyntaxNode): number {
  if (typeof value === 'boolean')
    return Number(value)
  if (typeof value !== 'number' || !Number.isSafeInteger(value))
    throw new InterpreterError('Expected an integer index or pointer offset', node)
  return value
}

function offsetPointer(context: InterpreterContext, pointer: Extract<CppValue, { type: 'pointer' }>, offset: number) {
  return { ...pointer, address: pointer.address + offset * pointerStride(context, pointer.pointee) }
}

/** Write a CppValue to memory at the given address+type. */
function writeValue(mem: MemoryManager, addr: number, type: CppType, value: CppValue) {
  if (typeof type === 'string') {
    mem.writeScalar(addr, type, value as number | boolean)
  }
  else if (type.type === 'pointer') {
    // Array-to-pointer decay: `int *p = arr` stores arr.base as the pointer address.
    if (typeof value === 'object' && value !== null && value.type === 'array') {
      mem.writeScalar(addr, type, value.base)
    }
    else {
      const ptrVal = value as { type: 'pointer', address: number }
      mem.writeScalar(addr, type, ptrVal.address)
    }
  }
  // struct/array: in-place, no write needed (they share the allocation)
}

// ── lvalue ────────────────────────────────────────────────────────

function* lvalue(
  node: SyntaxNode,
  context: InterpreterContext,
  mem: MemoryManager,
): Generator<void, [type: CppType, address: number, readOnly?: boolean]> {
  switch (node.type) {
    case 'parenthesized_expression':
      return yield* lvalue(node.namedChildren.find(child => child.type !== 'comment')!, context, mem)
    case 'string_literal':
    case 'concatenated_string': {
      const base = stringLiteralAddress(node, context)
      const size = mem.space.allocations.get(base)!.size
      return [{ type: 'array', of: 'char', size }, base]
    }
    case 'identifier': {
      context.currentNode = node
      for (let i = context.envStack.length - 1; i >= 0; i--) {
        const env = context.envStack[i]
        if (node.text in env) {
          const { address, type } = env[node.text]
          const alloc = mem.findAllocation(address)
          if (alloc?.dead)
            throw new UseAfterFreeError(address, node)
          return [type, address]
        }
      }
      asserts(node.text in context.globalEnv, `Variable ${node.text} not found`)
      const { address, type } = context.globalEnv[node.text]
      return [type, address]
    }
    case 'field_expression': {
      const argument = node.childForFieldName('argument')!
      const field = node.childForFieldName('field')!.text
      const operator = node.childForFieldName('operator')!
      if (operator.text === '.') {
        const [type, addr] = yield* lvalue(argument, context, mem)
        asserts(typeof type === 'object' && type.type === 'struct')
        const { address: fieldAddr, type: fieldType } = mem.fieldAddress(addr, field)
        return [fieldType, fieldAddr]
      }
      else if (operator.text === '->') {
        const [type, addr] = yield* lvalue(argument, context, mem)
        asserts(typeof type === 'object' && type.type === 'pointer')
        const ptrAddress = mem.readScalar(addr, type) as number
        recordAccess(context, 'read', argument, addr, type)
        if (ptrAddress === NULL_ADDRESS)
          throw new NullPointerError(node)
        const targetAlloc = mem.findAllocation(ptrAddress)
        if (targetAlloc?.dead)
          throw new UseAfterFreeError(ptrAddress, node)
        const { address: fieldAddr, type: fieldType } = mem.fieldAddress(ptrAddress, field)
        return [fieldType, fieldAddr]
      }
      throw new UnsupportedError(node.text, node)
    }
    case 'subscript_expression': {
      const array = node.childForFieldName('argument')!
      const index = node.childForFieldName('indices')!
      asserts(index.namedChildCount === 1, 'Unsupported: multiple indices')
      const [type, addr] = yield* lvalue(array, context, mem)
      const expression = index.namedChildren[0]
      const indexValue = elementOffset(checksDefined(yield* evaluate(expression, context, mem)), expression)
      if (typeof type === 'object' && type.type === 'array') {
        // Use elementAddressTyped so multi-dimensional arrays (where inner rows share
        // the same base address as the outer allocation) are indexed correctly.
        const { address: elemAddr, type: elemType } = mem.elementAddressTyped(addr, indexValue, type)
        return [elemType, elemAddr]
      }
      else if (typeof type === 'object' && type.type === 'pointer') {
        const pointer = readOperand(context, array, addr, type)
        asserts(typeof pointer === 'object' && pointer.type === 'pointer')
        const target = offsetPointer(context, pointer, indexValue)
        return [target.pointee, target.address, target.pointeeConst]
      }
      throw new Error(`subscript_expression: expected array or pointer type, got ${JSON.stringify(type)}`)
    }
    case 'pointer_expression': {
      const pointer = node.childForFieldName('argument')!
      const [type, addr] = yield* lvalue(pointer, context, mem)
      const operator = node.childForFieldName('operator')!
      asserts(operator.text === '*')
      asserts(typeof type === 'object' && type.type === 'pointer')
      const ptrAddress = mem.readScalar(addr, type) as number
      recordAccess(context, 'read', pointer, addr, type)
      if (ptrAddress === NULL_ADDRESS)
        throw new NullPointerError(node)
      return [type.to, ptrAddress, type.pointeeConst]
    }
    default:
      throw new UnsupportedError(`not a valid lvalue: ${node.text}`, node)
  }
}

function* writableTarget(node: SyntaxNode, context: InterpreterContext, mem: MemoryManager) {
  const target = yield* lvalue(node, context, mem)
  if (target[2])
    throw new InterpreterError('Cannot write through a pointer to const char', node)
  return target
}

// ── processAssignment ─────────────────────────────────────────────

function* processAssignment(
  node: SyntaxNode,
  context: InterpreterContext,
  mem: MemoryManager,
  reportType?: ReportType,
): Generator<void, CppValue> {
  const lhs = node.childForFieldName('left')!
  const rhs = node.childForFieldName('right')!
  let op = node.childForFieldName('operator')!.text
  let rhsType: CppType | undefined
  let value = checksDefined(yield* evaluate(rhs, context, mem, op === '=' ? undefined : t => rhsType = t))
  const [type, addr] = yield* writableTarget(lhs, context, mem)
  reportType?.(type)
  if (op !== '=') {
    op = op.slice(0, -1)
    // Read current value for compound assignment
    const currentValue = readOperand(context, lhs, addr, type)
    if (typeof currentValue === 'object' && currentValue.type === 'pointer') {
      if (op !== '+' && op !== '-')
        throw new UnsupportedError(`pointer operator: ${op}`, node)
      const offset = elementOffset(value, rhs)
      value = offsetPointer(context, currentValue, op === '+' ? offset : -offset)
    }
    else {
      value = applyBinary(node, op, currentValue, value, promotedType(type, rhsType))
    }
  }
  context.currentNode = node
  const newValue = convertValue(type, value)
  writeValue(mem, addr, type, newValue)
  recordAccess(context, 'write', lhs, addr, type)
  // Return the converted scalar without recording another operand access.
  return typeof type === 'string' ? mem.readScalar(addr, type) : newValue
}

// ── evaluate ──────────────────────────────────────────────────────

export function* evaluate(
  node: SyntaxNode,
  context: InterpreterContext,
  mem: MemoryManager,
  reportType?: ReportType,
): Generator<void, CppValue | null | undefined> {
  function setCurrentNode(n: SyntaxNode) {
    context.currentNode = n
  }
  setCurrentNode(node)

  switch (node.type) {
    case 'null':
      return null
    case 'true':
      return true
    case 'false':
      return false
    case 'char_literal':
      reportType?.('char')
      return charLiteral(node)
    case 'string_literal':
    case 'concatenated_string':
      return { type: 'pointer', address: stringLiteralAddress(node, context), pointee: 'char' }
    case 'number_literal': {
      const text = node.text
      const type = numberType(text)
      const single = type === 'float'
      const n = type === 'int' ? integerLiteral(text) : Number(single ? text.slice(0, -1) : text)
      if (Number.isNaN(n))
        throw new UnsupportedError(`numeric literal ${text}`, node)
      if (isFloating(type))
        reportType?.(type)
      return numericResult(type, n)
    }
    case 'subscript_expression':
    case 'identifier': {
      const [type, addr] = yield* lvalue(node, context, mem)
      reportType?.(type)
      return readOperand(context, node, addr, type)
    }
    case 'parenthesized_expression': {
      return yield* evaluate(unwrapParentheses(node), context, mem, reportType)
    }
    case 'compound_statement': {
      context.envStack.push({})
      let returnValue: CppValue | null = undefined!
      try {
        for (const child of node.namedChildren) {
          const ret = yield* evaluate(child, context, mem)
          if (ret !== undefined) {
            returnValue = ret
            break
          }
        }
      }
      catch (e) {
        // Runtime errors keep the faulting scope available for inspection.
        if (e instanceof Break || e instanceof Continue)
          leaveScope(context)
        throw e
      }
      leaveScope(context)

      const isFunctionBody = node.parent!.type === 'function_definition'
      if (isFunctionBody) {
        // Mark function parameter cells as dead (they were allocated on the stack
        // for this call). Skip struct/array pass-by-reference params that share
        // the original heap address.
        for (const env of context.envStack) {
          for (const { address } of Object.values(env)) {
            const alloc = mem.findAllocation(address)
            if (alloc && alloc.region === 'stack')
              alloc.dead = true
          }
        }
        context.envStack = context.callStack.pop()!.env
      }

      return returnValue
    }
    case 'return_statement': {
      const expr = node.firstNamedChild
      if (!expr)
        return null
      const returnValue = yield* evaluate(expr, context, mem)
      setCurrentNode(node)
      yield
      return returnValue
    }
    case 'expression_statement': {
      const expr = node.firstNamedChild
      if (expr)
        yield* evaluate(expr, context, mem)
      setCurrentNode(node)
      return yield
    }
    case 'binary_expression': {
      const op = node.childForFieldName('operator')!.text

      if (op === '<<') {
        const operands = coutOperands(node, context)
        if (operands) {
          for (const operand of operands) {
            if (isBuiltin(operand, 'endl', context)) {
              writeStdout(context, '\n')
              continue
            }
            let type: CppType | undefined
            const value = checksDefined(yield* evaluate(operand, context, mem, t => type = t))
            writeStdout(context, formatCout(value, type, context))
          }
          return true
        }
      }

      if (op === '&&' || op === '||') {
        const lhs = isTruthy(checksDefined(yield* evaluate(node.childForFieldName('left')!, context, mem)))
        if ((op === '&&' && !lhs) || (op === '||' && lhs))
          return lhs
        return isTruthy(checksDefined(yield* evaluate(node.childForFieldName('right')!, context, mem)))
      }

      let left: CppType | undefined, right: CppType | undefined
      const lhs = decayArray(checksDefined(yield* evaluate(node.childForFieldName('left')!, context, mem, t => left = t)))
      const rhs = decayArray(checksDefined(yield* evaluate(node.childForFieldName('right')!, context, mem, t => right = t)))

      const lPtr = lhs !== null && typeof lhs === 'object' && lhs.type === 'pointer'
      const rPtr = rhs !== null && typeof rhs === 'object' && rhs.type === 'pointer'
      if (lPtr && rPtr) {
        if (op === '-')
          return (lhs.address - rhs.address) / pointerStride(context, lhs.pointee)
        if (op === '<' || op === '>' || op === '<=' || op === '>=')
          return binaryOps[op](lhs.address, rhs.address)
      }
      if (lPtr && (op === '+' || op === '-')) {
        const offset = elementOffset(rhs, node)
        return offsetPointer(context, lhs, op === '+' ? offset : -offset)
      }
      if (rPtr && op === '+')
        return offsetPointer(context, rhs, elementOffset(lhs, node))

      const type = promotedType(left, right)
      if (arithmeticOps.includes(op))
        reportType?.(type)
      return applyBinary(node, op, lhs, rhs, type)
    }
    case 'unary_expression': {
      const op = node.childForFieldName('operator')!.text
      let type: CppType | undefined
      const operand = checksDefined(yield* evaluate(node.childForFieldName('argument')!, context, mem, t => type = t))
      if (op === '!')
        return !isTruthy(operand)
      asserts(op in unaryOps, `Unsupported unary operator: ${op}`)
      asserts(typeof operand !== 'object')
      const resultType = promotedType(type)
      reportType?.(resultType)
      return numericResult(resultType, unaryOps[op](operand))
    }
    case 'update_expression': {
      const operand = node.childForFieldName('argument')!
      const [type, addr] = yield* writableTarget(operand, context, mem)
      reportType?.(type)
      const isPostfix = node.firstChild!.isNamed
      const op = node.childForFieldName('operator')!.text
      asserts(op === '++' || op === '--')
      const old = readOperand(context, operand, addr, type)
      // Pointer increment/decrement (stride-scaled)
      if (typeof old === 'object' && old.type === 'pointer') {
        const newVal = offsetPointer(context, old, op === '++' ? 1 : -1)
        writeValue(mem, addr, type, newVal)
        recordAccess(context, 'write', operand, addr, type)
        return isPostfix ? old : newVal
      }
      const newVal = convertValue(type, binaryOps[op[0]](old, 1))
      writeValue(mem, addr, type, newVal)
      recordAccess(context, 'write', operand, addr, type)
      return isPostfix ? old : newVal
    }
    case 'assignment_expression':
      return yield* processAssignment(node, context, mem, reportType)
    case 'pointer_expression': {
      const argument = node.childForFieldName('argument')!
      const operator = node.childForFieldName('operator')!
      if (operator.text === '*') {
        const pointer = yield* evaluate(argument, context, mem)
        asserts(typeof pointer === 'object' && pointer?.type === 'pointer')
        if (pointer.address === NULL_ADDRESS)
          throw new NullPointerError(node)
        const targetAlloc = mem.findAllocation(pointer.address)
        if (targetAlloc?.dead)
          throw new UseAfterFreeError(pointer.address, node)
        // Re-evaluating the operand to discover its type could repeat i++.
        reportType?.(pointer.pointee)
        return readOperand(context, node, pointer.address, pointer.pointee)
      }
      else if (operator.text === '&') {
        const [pointee, addr, pointeeConst] = yield* lvalue(argument, context, mem)
        return { type: 'pointer', address: addr, pointee, pointeeConst }
      }
      throw new UnsupportedError(operator.text, node)
    }
    case 'declaration': {
      const typeNode = node.childForFieldName('type')!
      for (const declarator of node.childrenForFieldName('declarator')) {
        const { type, name, value, identifier } = yield* processDeclaration(
          typeNode,
          declarator,
          context,
          mem,
        )
        asserts(!(name in context.envStack.at(-1)!), `Variable ${name} already declared`)
        // Structs and arrays already have their allocation created by initializeValue;
        // bind the variable directly to the base address instead of allocating a duplicate.
        let addr: number
        if (typeof value === 'object' && (value.type === 'struct' || value.type === 'array')) {
          addr = value.base
        }
        else {
          addr = mem.alloc(type, 'stack', value ?? undefined)
        }
        context.envStack.at(-1)![name] = { type, address: addr, declaration: identifier.startIndex }
        recordAccess(context, 'write', identifier, addr, type)
        // Capture a `@viz-layout` comment sitting directly above this
        // function-body declaration (the demo template's shape).
        recordVarLayout(node, name, context)
      }
      setCurrentNode(node)
      return yield
    }
    case 'call_expression': {
      if (context.callStack.length >= MAX_CALL_DEPTH)
        throw new StackOverflowError(`Stack overflow: call depth exceeded ${MAX_CALL_DEPTH}`, node)
      const func = node.childForFieldName('function')!
      if (isBuiltin(func, 'printf', context)) {
        const args: (CppValue | null)[] = []
        for (const arg of node.childForFieldName('arguments')!.namedChildren) {
          if (arg.type !== 'comment')
            args.push(checksDefined(yield* evaluate(arg, context, mem)))
        }
        setCurrentNode(node)
        return writeStdout(context, formatPrintf(args, context))
      }
      asserts(func.type === 'identifier')

      // Built-in: breakpoint() pauses execution and stops play mode
      if (func.text === 'breakpoint') {
        setCurrentNode(node)
        context.hitBreakpoint = true
        yield
        return null
      }

      asserts(func.text in context.functions)
      const { params, body, returnType } = context.functions[func.text]
      reportType?.(returnType)
      const argumentsNode = node.childForFieldName('arguments')!.namedChildren
      asserts(argumentsNode.length === params.length)
      const args: CppValue[] = []

      for (let i = 0; i < params.length; i++) {
        const arg = argumentsNode[i]
        const value = checksDefined(yield* evaluate(arg, context, mem))
        args.push(convertValue(params[i].type, value, arg))
      }

      const newEnv: Record<string, EnvEntry> = {}
      for (const [i, value] of args.entries()) {
        const { name, type, identifier } = params[i]
        const address = typeof value === 'object' && (value.type === 'struct' || value.type === 'array')
          ? value.base
          : mem.alloc(type, 'stack', value)
        newEnv[name] = { type, address, declaration: identifier.startIndex }
      }

      context.callStack.push({ env: context.envStack })
      context.envStack = [newEnv]

      const trace = context.trace
      const caller = trace?.statement
      if (trace)
        trace.statement = []
      const result = yield* evaluate(body, context, mem)
      if (trace && caller)
        trace.statement = caller
      return result === undefined || returnType === 'void' ? result : convertValue(returnType, result)
    }
    case 'field_expression': {
      const argument = node.childForFieldName('argument')!
      const field = node.childForFieldName('field')!.text
      const operator = node.childForFieldName('operator')!
      if (operator.text === '.') {
        const [type, addr] = yield* lvalue(node, context, mem)
        reportType?.(type)
        return readOperand(context, node, addr, type)
      }
      else if (operator.text === '->') {
        const argumentValue = checksDefined(yield* evaluate(argument, context, mem))
        asserts(typeof argumentValue === 'object' && argumentValue !== null && argumentValue.type === 'pointer')
        if (argumentValue.address === NULL_ADDRESS)
          throw new NullPointerError(node)
        const targetAlloc = mem.findAllocation(argumentValue.address)
        if (targetAlloc?.dead)
          throw new UseAfterFreeError(argumentValue.address, node)
        const { address: fieldAddr, type: fieldType } = mem.fieldAddress(argumentValue.address, field)
        reportType?.(fieldType)
        return readOperand(context, node, fieldAddr, fieldType)
      }
      throw new UnsupportedError(node.text, node)
    }
    case 'new_expression': {
      const type = allocatedType(node)

      if (typeof type === 'object' && type.type === 'struct') {
        asserts(type.name in context.structs, `Struct ${type.name} not found`)
        const base = mem.allocStruct(type.name, 'heap')

        // Support constructor arguments: write arg values to field addresses
        const argsNode = node.childForFieldName('arguments')
        if (argsNode) {
          const argNodes = argsNode.namedChildren
          const fieldNames = Object.keys(context.structs[type.name])
          for (let i = 0; i < argNodes.length && i < fieldNames.length; i++) {
            const argValue = checksDefined(yield* evaluate(argNodes[i], context, mem))
            const { address: fieldAddr, type: fieldType } = mem.fieldAddress(base, fieldNames[i])
            writeValue(mem, fieldAddr, fieldType, convertValue(fieldType, argValue, argNodes[i]))
          }
        }

        return {
          type: 'pointer',
          address: base,
          pointee: type,
        }
      }
      else {
        // Primitive type on the heap
        const val = getGeneratorReturn(initializeValueForNew(type, context, mem))
        const addr = mem.alloc(type, 'heap', val)
        return {
          type: 'pointer',
          address: addr,
          pointee: type,
        }
      }
    }
    case 'delete_expression': {
      asserts(node.childCount !== 4, 'Unsupported: delete expression with array')
      const [type, addr] = yield* lvalue(node.lastNamedChild!, context, mem)
      asserts(typeof type === 'object' && type.type === 'pointer')
      const ptrAddress = mem.readScalar(addr, type) as number
      recordAccess(context, 'read', node.lastNamedChild!, addr, type)
      if (ptrAddress === NULL_ADDRESS)
        throw new NullPointerError(node)
      mem.free(ptrAddress)
      return
    }
    case 'if_statement': {
      const condition = yield* evaluate(node.childForFieldName('condition')!, context, mem)
      const thenBlock = node.childForFieldName('consequence')!
      const elseBlock = node.childForFieldName('alternative')
      if (isTruthy(condition!))
        return yield* evaluate(thenBlock, context, mem)
      else if (elseBlock)
        return yield* evaluate(elseBlock, context, mem)
      return
    }
    case 'else_clause': {
      return yield* evaluate(node.namedChildren[0], context, mem)
    }
    case 'condition_clause': {
      const result = checksDefined(yield* evaluate(node.childForFieldName('value')!, context, mem))
      setCurrentNode(node)
      yield
      return result
    }
    case 'conditional_expression': {
      const condition = checksDefined(yield* evaluate(node.childForFieldName('condition')!, context, mem))
      setCurrentNode(node)
      yield
      const takeFirst = isTruthy(condition)
      const chosen = node.childForFieldName(takeFirst ? 'consequence' : 'alternative')!
      let chosenType: CppType | undefined
      const value = yield* evaluate(chosen, context, mem, type => chosenType = type)
      if (typeof value === 'number' || typeof value === 'boolean' || value === null) {
        const other = node.childForFieldName(takeFirst ? 'alternative' : 'consequence')
        const selected = chosenType ?? (typeof value === 'boolean' ? 'bool' : 'int')
        const type = conditionalType(selected, unevaluatedType(other, context))
        const nullPointer = typeof type === 'object' && type.type === 'pointer'
          && (value === null || (value === 0 && selected === 'int' && unwrapParentheses(chosen).type === 'number_literal'))
        if (nullPointer || (typeof type === 'string' && value !== null)) {
          reportType?.(type)
          // Integer literals can exceed the signed width of an int storage cell.
          return type === 'int' ? numericResult(type, Number(value)) : convertValue(type, value)
        }
      }
      if (chosenType)
        reportType?.(chosenType)
      return value
    }
    case 'break_statement':
      throw new Break('Break')
    case 'continue_statement':
      throw new Continue('Continue')
    case 'while_statement': {
      const conditionNode = node.childForFieldName('condition')!
      let condition = isTruthy((yield* evaluate(conditionNode, context, mem))!)
      const body = node.childForFieldName('body')!
      let returnValue: CppValue | null | undefined = undefined!
      while (condition) {
        try {
          returnValue = yield* evaluate(body, context, mem)
        }
        catch (e) {
          if (e instanceof Break)
            break
          if (e instanceof Continue) {
            condition = isTruthy((yield* evaluate(conditionNode, context, mem))!)
            continue
          }
          throw e
        }
        if (returnValue !== undefined)
          return returnValue
        condition = isTruthy((yield* evaluate(conditionNode, context, mem))!)
      }
      return
    }
    case 'do_statement': {
      const body = node.childForFieldName('body')!
      const condition = node.childForFieldName('condition')!
      while (true) {
        try {
          const result = yield* evaluate(body, context, mem)
          if (result !== undefined)
            return result
        }
        catch (e) {
          if (e instanceof Break)
            break
          if (!(e instanceof Continue))
            throw e
        }
        const repeat = isTruthy(checksDefined(yield* evaluate(condition, context, mem)))
        setCurrentNode(condition)
        yield
        if (!repeat)
          break
      }
      return
    }
    case 'for_statement': {
      const init = node.childForFieldName('initializer')
      const condition = node.childForFieldName('condition')
      const update = node.childForFieldName('update')
      const body = node.childForFieldName('body')!
      if (init) {
        context.envStack.push({})
        yield* evaluate(init, context, mem)
        if (init.type !== 'declaration') {
          setCurrentNode(init)
          yield
        }
      }
      let result: CppValue | null | undefined
      while (true) {
        const repeat = !condition || isTruthy(checksDefined(yield* evaluate(condition, context, mem)))
        // An omitted test still provides a pause point in an empty loop.
        setCurrentNode(condition ?? node.firstChild!)
        yield
        if (!repeat)
          break
        try {
          result = yield* evaluate(body, context, mem)
          if (result !== undefined)
            break
        }
        catch (e) {
          if (e instanceof Break)
            break
          if (!(e instanceof Continue))
            throw e
        }
        if (update) {
          yield* evaluate(update, context, mem)
          setCurrentNode(update)
          yield
        }
      }
      if (init)
        leaveScope(context)
      return result
    }
    case 'using_declaration':
    case 'comment':
      return
    default:
      throw new UnsupportedError(node.type, node)
  }
}

// Helper for new_expression with primitive types
function* initializeValueForNew(
  type: CppType,
  _context: InterpreterContext,
  _mem: MemoryManager,
): Generator<void, CppValue> {
  switch (type) {
    case 'int':
    case 'float':
    case 'double':
    case 'char':
      return 0
    case 'bool':
      return false
    default:
      throw new UnsupportedError(`new with type ${JSON.stringify(type)}`)
  }
}

// Register evaluate into declarations.ts to break the circular dependency
setEvaluate(evaluate)
