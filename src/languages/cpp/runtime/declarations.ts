import type { Node as SyntaxNode } from 'web-tree-sitter'
import type { MemoryManager } from './memory'
import type { CppType, CppValue, InterpreterContext, NamedDeclaration } from './types'
import { parseLayoutAnnotation } from '~/composables/vizAnnotations'
import { asserts, checksDefined, convertValue, getGeneratorReturn } from './helpers'
import { literalBytes, numericLiteral } from './literals'
import { NULL_ADDRESS, UnsupportedError } from './types'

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
          // A function signature describes its parameters without allocating cells.
          value: type.parent?.type === 'parameter_declaration' ? undefined : yield* initializeValue(baseType, context, mem),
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
        const initializer = declarator.childForFieldName('value')!
        // A char array owns a writable copy, including the terminating zero.
        if (baseType === 'char' && target.type === 'array_declarator'
          && (initializer.type === 'string_literal' || initializer.type === 'concatenated_string')) {
          const bytes = literalBytes(initializer)
          const bound = target.childForFieldName('size')
          const size = bound ? numericLiteral(bound.text) : bytes.length + 1
          asserts(size > bytes.length, 'String literal is too long for the char array')
          const array = yield* helper({ type: 'array', of: 'char', size }, target.childForFieldName('declarator')!)
          const value = array.value
          asserts(typeof value === 'object' && value.type === 'array')
          mem.space.buffer.set(bytes, value.base)
          return array
        }
        const declaration = yield* helper(baseType, target)
        const value = yield* initializeValue(declaration.type, context, mem, initializer)
        const destination = declaration.value
        if (typeof destination === 'object' && destination.type === 'struct') {
          mem.writeStruct(destination.base, mem.snapshotStruct(destination.name, value))
          return declaration
        }
        return { ...declaration, value }
      }
      case 'pointer_declarator':
        return yield* helper(
          { type: 'pointer', to: baseType },
          declarator.childForFieldName('declarator')!,
        )
      case 'array_declarator': {
        const target = declarator.childForFieldName('declarator')!
        // Only the dimension next to the parameter name decays to a pointer.
        // In int rows[][3], the pointee is still an entire row of three ints.
        if (type.parent?.type === 'parameter_declaration' && target.type === 'identifier')
          return yield* helper({ type: 'pointer', to: baseType }, target)
        return yield* helper(
          {
            type: 'array',
            of: baseType,
            size: numericLiteral(declarator.childForFieldName('size')!.text),
          },
          target,
        )
      }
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
  return convertValue(type, checksDefined(yield* _evaluate(initializer, context, mem)))
}
