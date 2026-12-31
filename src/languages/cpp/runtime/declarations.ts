import type { Node as SyntaxNode } from 'web-tree-sitter'
import type { MemoryManager } from './memory'
import type { CppType, CppValue, InterpreterContext, NamedDeclaration } from './types'
import { parseLayoutAnnotation } from '~/composables/vizAnnotations'
import { asserts, checksDefined, convertValue, getGeneratorReturn, unwrapParentheses } from './helpers'
import { integerLiteral, literalBytes } from './literals'
import { InterpreterError, NULL_ADDRESS, UnsupportedError } from './types'

/**
 * Record a `@viz-layout` hint for the variable `name` declared by `declNode`,
 * read from a comment sitting immediately above the declaration (file-scope or
 * inside a function body). Deliberately a single-step previousSibling check —
 * stricter than the multi-step struct-field `@arrow-*` walk in
 * interpreter/index.ts — so only a comment IMMEDIATELY above the declaration
 * counts. A hint on a non-array carrier is still recorded here (the check is
 * type-agnostic); the values lens is what gates attachment on the root being
 * an array, so scalars silently ignore it.
 */
export function recordVarLayout(declNode: SyntaxNode, name: string, context: InterpreterContext): void {
  // The annotation must be the declaration's direct previous sibling: a comment
  // parses to a hint; anything else (a preceding statement or the block's `{`)
  // means none.
  const prev = declNode.previousSibling
  if (prev?.type === 'comment') {
    const hint = parseLayoutAnnotation(prev.text)
    if (hint)
      context.varLayoutMeta[name] = hint
  }
}

// Circular dependency resolution: evaluate.ts calls processDeclaration,
// and initializeValue needs to call evaluate for initializer expressions.
// We break the cycle with a late-bound function reference.
let _evaluate: ((
  node: SyntaxNode,
  context: InterpreterContext,
  mem: MemoryManager,
) => Generator<void, CppValue | null | undefined>) | undefined

export function setEvaluate(fn: typeof _evaluate) {
  _evaluate = fn
}

interface Declaration extends NamedDeclaration {
  params?: NamedDeclaration[]
  value?: CppValue
}

function arrayBound(declarator: SyntaxNode, inferred?: number) {
  const bound = declarator.childForFieldName('size')
  if (!bound && inferred !== undefined)
    return inferred
  const value = bound && unwrapParentheses(bound)
  const size = value?.type === 'number_literal' ? integerLiteral(value.text) : Number.NaN
  if (!Number.isSafeInteger(size) || size <= 0)
    throw new InterpreterError('Array bound must be a positive integer literal', bound ?? declarator)
  return size
}

function checkQualifiers(type: SyntaxNode, declarator: SyntaxNode) {
  const target = declarator.type === 'init_declarator' ? declarator.childForFieldName('declarator')! : declarator
  let pointeeConst = false
  for (const child of type.parent!.namedChildren) {
    if (child.type === 'storage_class_specifier')
      throw new UnsupportedError(`${child.text} declaration`, child)
    if (child.type !== 'type_qualifier')
      continue
    if (child.text !== 'const' || type.text !== 'char' || target.type !== 'pointer_declarator')
      throw new UnsupportedError(`${child.text} qualifier`, child)
    pointeeConst = true
  }
  return pointeeConst
}

export function* processDeclaration(
  type: SyntaxNode,
  declarator: SyntaxNode,
  context: InterpreterContext,
  mem: MemoryManager,
): Generator<void, Declaration> {
  asserts(['type_identifier', 'primitive_type'].includes(type.type))
  asserts([
    'identifier',
    'field_identifier',
    'pointer_declarator',
    'array_declarator',
    'function_declarator',
    'init_declarator',
  ].includes(declarator.type))

  const pointeeConst = checkQualifiers(type, declarator)
  const baseType: CppType = type.type === 'primitive_type'
    ? type.text as CppType
    : { type: 'struct', name: type.text }

  return yield* helper(baseType, declarator)

  function* helper(baseType: CppType, declarator: SyntaxNode): Generator<void, Declaration> {
    switch (declarator.type) {
      case 'field_identifier':
        // Struct field declarations only need type and name, no allocation
        return {
          type: baseType,
          identifier: declarator,
          name: declarator.text,
        }
      case 'identifier':
        return {
          type: baseType,
          identifier: declarator,
          name: declarator.text,
          value: (yield* initializeValue(baseType, context, mem))!,
        }
      case 'function_declarator': {
        const parameters = declarator
          .childForFieldName('parameters')!
          .namedChildren
          .filter(param => param.type !== 'comment')
        const params = parameters.length === 1 && parameters[0].text === 'void'
          ? []
          : parameters.map((param) => {
              const paramType = param.childForFieldName('type')
              const paramDeclarator = param.childForFieldName('declarator')
              if (!paramType)
                throw new UnsupportedError('parameter declaration', param)
              if (!paramDeclarator || paramDeclarator.type.startsWith('abstract_'))
                throw new UnsupportedError('unnamed parameter', param)
              if (param.descendantsOfType('reference_declarator').length)
                throw new UnsupportedError('reference parameter', param)
              return getGeneratorReturn(processDeclaration(paramType, paramDeclarator, context, mem))
            })
        return {
          type: baseType,
          identifier: declarator.childForFieldName('declarator')!,
          name: declarator.childForFieldName('declarator')!.text,
          params,
        }
      }
      case 'init_declarator': {
        const target = declarator.childForFieldName('declarator')!
        const initializer = unwrapParentheses(declarator.childForFieldName('value')!)
        if (target.type === 'array_declarator') {
          const identifier = target.childForFieldName('declarator')!
          if (baseType !== 'char' || identifier.type !== 'identifier'
            || (initializer.type !== 'string_literal' && initializer.type !== 'concatenated_string')) {
            throw new UnsupportedError('array initializer', initializer)
          }
          const bytes = literalBytes(initializer)
          const size = arrayBound(target, bytes.length + 1)
          const region = context.envStack.length ? 'stack' : 'global'
          context.currentNode = initializer
          const base = mem.allocString(bytes, size, region, false)
          return {
            type: { type: 'array', of: 'char', size },
            identifier,
            name: identifier.text,
            value: { type: 'array', base, length: size, elementType: 'char' },
          }
        }
        const declaration = yield* helper(baseType, target)
        declaration.value = yield* initializeValue(declaration.type, context, mem, initializer)
        context.currentNode = initializer
        return declaration
      }
      case 'pointer_declarator': {
        const qualifier = declarator.namedChildren.find(child => child.type === 'type_qualifier')
        if (qualifier)
          throw new UnsupportedError(`${qualifier.text} pointer qualifier`, qualifier)
        const pointer: CppType = { type: 'pointer', to: baseType }
        if (pointeeConst && baseType === 'char')
          pointer.pointeeConst = true
        return yield* helper(pointer, declarator.childForFieldName('declarator')!)
      }
      case 'array_declarator':
        return yield* helper(
          {
            type: 'array',
            of: baseType,
            size: arrayBound(declarator),
          },
          declarator.childForFieldName('declarator')!,
        )
      default:
        throw new Error(`Unsupported declarator type: ${declarator.type}`)
    }
  }
}

export function* initializeValue(
  type: CppType,
  context: InterpreterContext,
  mem: MemoryManager,
  initializer?: SyntaxNode,
): Generator<void, CppValue> {
  if (!initializer) {
    switch (type) {
      case 'int':
      case 'float':
      case 'double':
      case 'char':
        return 0
      case 'bool':
        return false
      case 'void':
        throw new Error('Cannot initialize void type')
      default:
        switch (type.type) {
          case 'pointer':
            return { type: 'pointer', address: NULL_ADDRESS, pointee: type.to }
          case 'array': {
            const base = mem.allocArray(type.of, type.size, 'stack')
            // allocArray carves out the full flat block for all elements.
            // Scalar/pointer elements default to zero (buffer is zeroed on alloc).
            // Nested struct/array elements are already inline — no separate allocation needed.
            return { type: 'array', base, length: type.size, elementType: type.of }
          }
          case 'struct': {
            asserts(type.name in context.structs, `Struct ${type.name} not found`)
            const base = mem.allocStruct(type.name, 'stack')
            // allocStruct carves out the full flat block for all fields (including nested
            // struct/array fields inline). No separate per-field allocation is needed.
            return { type: 'struct', name: type.name, base }
          }
        }
    }
  }

  asserts(initializer.type !== 'initializer_list', 'Unsupported: initializer_list')
  asserts(_evaluate, 'evaluate function not registered — call setEvaluate() first')
  const value = checksDefined(yield* _evaluate(initializer, context, mem))
  return convertValue(type, value, initializer)
}
