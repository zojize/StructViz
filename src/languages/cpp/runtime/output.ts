import type { Node as SyntaxNode } from 'web-tree-sitter'
import type { CppType, CppValue, InterpreterContext } from './types'
import { asserts, outsideArray } from './helpers'
import { InterpreterError, NULL_ADDRESS, NullPointerError, UnsupportedError, UseAfterFreeError } from './types'

export function isBuiltin(node: SyntaxNode, name: string, context: InterpreterContext): boolean {
  if (node.type === 'qualified_identifier') {
    const scope = node.childForFieldName('scope')
    const identifier = node.childForFieldName('name')!
    if (!scope && identifier.type === 'qualified_identifier')
      return isBuiltin(identifier, name, context)
    return scope?.text === 'std' && identifier.text === name
  }
  return node.type === 'identifier' && node.text === name
    && !(name in context.functions) && !(name in context.globalEnv)
    && !context.envStack.some(env => name in env)
}

/** Only a chain rooted at the output stream is insertion. Its operands may themselves shift. */
export function coutOperands(node: SyntaxNode, context: InterpreterContext): SyntaxNode[] | undefined {
  const operands: SyntaxNode[] = []
  while (node.type === 'binary_expression' && node.childForFieldName('operator')!.text === '<<') {
    operands.push(node.childForFieldName('right')!)
    node = node.childForFieldName('left')!
    while (node.type === 'parenthesized_expression')
      node = node.firstNamedChild!
  }
  if (isBuiltin(node, 'cout', context))
    return operands.reverse()
}

type Argument = CppValue | null

function addressOf(value: Argument): number {
  if (value === null)
    return NULL_ADDRESS
  asserts(typeof value === 'object' && value.type !== 'struct', 'Expected a pointer or array')
  return value.type === 'pointer' ? value.address : value.base
}

function formatPointer(value: Argument): string {
  return `0x${(addressOf(value) >>> 0).toString(16)}`
}

// Format one code unit per byte. A UTF-8 character can span several
// insertions, printf calls and even execution steps in the same run.
export function writeStdout(context: InterpreterContext, bytes: string): number {
  context.stdoutDecoder ??= new TextDecoder('utf-8', { ignoreBOM: true })
  const data = new Uint8Array(bytes.length)
  for (let i = 0; i < bytes.length; i++)
    data[i] = bytes.charCodeAt(i)
  context.stdout += context.stdoutDecoder.decode(data, { stream: true })
  return data.length
}

function isCharBuffer(value: Extract<CppValue, object>) {
  return (value.type === 'pointer' && value.pointee === 'char')
    || (value.type === 'array' && value.elementType === 'char')
}

function readByteString(value: Argument, context: InterpreterContext): string {
  const mem = context.memory
  const start = addressOf(value)
  if (start === NULL_ADDRESS)
    throw new NullPointerError()
  asserts(typeof value === 'object' && value && isCharBuffer(value), 'Expected a char pointer or char array')
  if (value.type === 'pointer' && outsideArray(value))
    throw new InterpreterError('String pointer out of bounds')
  const byte = mem.describeByte(start)
  if (!byte || byte.allocation.dead)
    throw new UseAfterFreeError(start)
  asserts(!byte.isPadding && byte.leafType === 'char', 'Expected a char pointer or char array')
  // Pointer decay loses the array length. The layout still knows the end of
  // this field or row, even when there are more bytes in the allocation.
  const limit = byte.arrayEnd ?? byte.leafBase + byte.leafSize
  const end = value.type === 'array' ? Math.min(start + value.length, limit) : limit
  const bytes = mem.space.buffer.subarray(start, end)
  const nul = bytes.indexOf(0)
  // Even a failed scan has read the bytes up to the allocation boundary.
  if (context.trace) {
    const scan = { kind: 'read' as const, address: start, length: nul < 0 ? bytes.length : nul + 1 }
    context.trace.step.push(scan)
    context.trace.statement.push(scan)
  }
  asserts(nul !== -1, 'Unterminated C string')
  return String.fromCharCode(...bytes.subarray(0, nul))
}

const streamPrecision = new Intl.NumberFormat('en-US', {
  notation: 'scientific',
  maximumSignificantDigits: 6,
  roundingMode: 'halfEven',
})
const fixedPrecisions = new Map<number, Intl.NumberFormat>()

// Give the formatter the binary value's extra digits. Its shortest decimal
// spelling can look like an exact tie even when the stored number is below it.
function decimalInput(value: number) {
  if (value === 0)
    return value
  return Number.isInteger(value) ? BigInt(value) : value.toPrecision(100) as `${number}`
}

function formatFixed(value: number, digits: number) {
  let formatter = fixedPrecisions.get(digits)
  if (!formatter) {
    formatter = new Intl.NumberFormat('en-US', {
      useGrouping: false,
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
      roundingMode: 'halfEven',
    })
    fixedPrecisions.set(digits, formatter)
  }
  return formatter.format(decimalInput(value))
}

function formatFloat(value: number): string {
  if (!Number.isFinite(value))
    return Number.isNaN(value) ? 'nan' : value < 0 ? '-inf' : 'inf'
  if (Object.is(value, -0))
    return '-0'
  // Default stream notation switches at the rounded exponent.
  const [mantissa, power] = streamPrecision.format(decimalInput(value)).split('E')
  const exponent = Number(power)
  if (exponent >= 6 || exponent < -4)
    return `${mantissa}e${exponent < 0 ? '-' : '+'}${String(Math.abs(exponent)).padStart(2, '0')}`
  return String(Number(`${mantissa}e${power}`))
}

export function formatCout(value: Argument, type: CppType | undefined, context: InterpreterContext): string {
  if (typeof value === 'boolean')
    return value ? '1' : '0'
  if (typeof value === 'number') {
    if (type === 'char')
      return String.fromCharCode(value & 0xFF)
    if (type === 'float' || type === 'double' || !Number.isInteger(value))
      return formatFloat(value)
    return String(value)
  }
  if (value && isCharBuffer(value))
    return readByteString(value, context)
  return formatPointer(value)
}

export function formatPrintf(args: Argument[], context: InterpreterContext, list: SyntaxNode): string {
  if (!args.length)
    throw new InterpreterError('printf requires a format string', list)
  const format = readByteString(args[0], context)
  let index = 1
  return format.replace(/%(?:\.(\d+))?(.|$)/g, (spec, precision: string | undefined, kind: string) => {
    if (spec === '%%')
      return '%'
    if (!kind || (precision !== undefined && kind !== 'f'))
      throw new UnsupportedError(`printf conversion ${spec}`, list)
    if (index >= args.length)
      throw new InterpreterError(`Missing printf argument for ${spec}`, list)
    const value = args[index++]
    if (kind === 's')
      return readByteString(value, context)
    if (kind === 'p')
      return formatPointer(value)
    asserts(typeof value === 'number' || typeof value === 'boolean', `Expected a number for ${spec}`)
    const n = Number(value)
    switch (kind) {
      case 'd':
      case 'i': return String(n | 0)
      case 'u': return String(n >>> 0)
      case 'x': return (n >>> 0).toString(16)
      case 'X': return (n >>> 0).toString(16).toUpperCase()
      case 'c': return String.fromCharCode(n & 0xFF)
      case 'f': {
        const digits = Number(precision ?? 6)
        asserts(digits <= 100, 'printf precision must be at most 100')
        return Number.isFinite(n) ? formatFixed(n, digits) : formatFloat(n)
      }
      default: throw new UnsupportedError(`printf conversion ${spec}`, list)
    }
  })
}
