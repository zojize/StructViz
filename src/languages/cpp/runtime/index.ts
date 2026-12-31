import type { MaybeRefOrGetter } from 'vue'
import type { Node as SyntaxNode, Tree } from 'web-tree-sitter'
import type { CppType, FieldMeta, InterpreterContext } from './types'
import { toValue } from 'vue'
import { parseFieldAnnotations, parseStructAnnotations } from '~/composables/vizAnnotations'
import { processDeclaration, recordVarLayout } from './declarations'
import { evaluate } from './evaluate'
import { asserts, getGeneratorReturn } from './helpers'
import { computeStructLayout } from './layout'
import { createAddressSpace } from './memory'
import { InterpreterError } from './types'

export type { MemoryManager } from './memory'
export { NULL_ADDRESS } from './types'
export type { AddressSpace, CppType, CppValue, InterpreterContext, MemoryRegion } from './types'
export { InterpreterError, NullPointerError, UnsupportedError, UseAfterFreeError } from './types'

export function useCppInterpreter(tree: MaybeRefOrGetter<Tree | void>, retainTree?: (tree: Tree) => () => void) {
  // The adapter publishes the entire step, including its effects, in one update.
  // Keep the generator and memory private until that publication.
  let live = createCppRun()
  let program: { tree: Tree, release?: () => void } | undefined

  function init() {
    const previous = program
    const source = toValue(tree)
    program = source ? { tree: source, release: retainTree?.(source) } : undefined
    const run = createCppRun()
    try {
      asserts(source, 'C++ grammar not ready')
      run.init(source)
      run.setEndianness(live.context.endianness)
    }
    finally {
      live = run
      previous?.release?.()
    }
  }

  function reset() {
    live = createCppRun()
    program?.release?.()
    program = undefined
  }

  // A suspended generator cannot be cloned. Replays share the current
  // program's tree lease but have their own generator, frames and memory.
  function fork() {
    asserts(program)
    const run = createCppRun()
    run.init(program.tree)
    run.setEndianness(live.context.endianness)
    return run
  }

  return {
    get context() { return live.context },
    get isActive() { return live.isActive },
    init,
    reset,
    fork,
    adopt(run: ReturnType<typeof createCppRun>) { live = run },
    step: () => live.step(),
    setEndianness: (e: 'le' | 'be') => live.setEndianness(e),
  }
}

function checkSyntax(node: SyntaxNode) {
  if (!node.hasError)
    return
  while (!node.isError && !node.isMissing) {
    // Missing punctuation can be an anonymous child.
    const child = node.children.find(child => child.hasError)
    if (!child)
      break
    node = child
  }
  const message = node.isMissing ? `Expected '${node.type}'` : `Syntax error near '${node.text.slice(0, 40)}'`
  throw new InterpreterError(message, node, 'parse')
}

function createCppRun() {
  const mem = createAddressSpace()

  const context: InterpreterContext & { trace: NonNullable<InterpreterContext['trace']> } = {
    structs: {},
    structLayouts: {},
    structFieldMeta: {},
    structMeta: {},
    varLayoutMeta: {},
    functions: {},
    globalEnv: {},
    envStack: [],
    callStack: [],
    memory: mem,
    stdout: '',
    stringLiterals: new Map(),
    trace: { statement: [], step: [] },
    hitBreakpoint: false,
    endianness: 'le',
  }
  let gen: Generator | undefined

  /**
   * Toggle endianness live. Byte-swaps every existing scalar so stored values
   *  remain semantically consistent; subsequent reads/writes use the new order.
   */
  function setEndianness(e: 'le' | 'be') {
    if (context.endianness === e)
      return
    mem.setEndianness(e)
    context.endianness = e
  }

  return {
    context: context as Readonly<typeof context>,
    init,
    step,
    setEndianness,
    get isActive() { return gen !== undefined },
  }

  function finish() {
    gen = undefined
    if (context.stdoutDecoder)
      context.stdout += context.stdoutDecoder.decode()
  }

  function init({ rootNode }: Tree) {
    try {
      checkSyntax(rootNode)
      loadDeclarations(rootNode)
      asserts('main' in context.functions, 'Expected a main() function')
    }
    catch (e) {
      finish()
      context.currentNode = e instanceof InterpreterError ? e.node ?? context.currentNode : undefined
      throw e
    }
    gen = evaluate(context.functions.main.body, context, mem)
    context.callStack.push({ env: [] })
  }

  function loadDeclarations(rootNode: SyntaxNode) {
    for (const node of rootNode.namedChildren) {
      switch (node.type) {
        case 'struct_specifier': {
          const name = node.childForFieldName('name')!.text
          const fields: Record<string, CppType> = {}
          const fieldMeta: Record<string, FieldMeta> = {}

          for (const field of node.childForFieldName('body')!.namedChildren) {
            if (field.type !== 'field_declaration')
              continue
            const { type, name: fieldName } = getGeneratorReturn(processDeclaration(
              field.childForFieldName('type')!,
              field.childForFieldName('declarator')!,
              context,
              mem,
            ))
            fields[fieldName] = type

            // Walk backwards from this field to find a preceding comment with annotations
            let prev = field.previousSibling
            while (prev) {
              if (prev.type === 'comment') {
                const parsed = parseFieldAnnotations(prev.text)
                if (parsed)
                  fieldMeta[fieldName] = parsed
                break
              }
              if (prev.type === 'field_declaration')
                break
              prev = prev.previousSibling
            }
          }
          context.structs[name] = fields
          const layout = computeStructLayout(name, fields, (depName) => {
            const cached = context.structLayouts[depName]
            if (!cached)
              throw new Error(`Struct ${depName} used before declaration in struct ${name}`)
            return cached
          })
          context.structLayouts[name] = layout
          mem.registerStructLayout(name, layout)
          context.structFieldMeta[name] = fieldMeta

          // Walk backwards from the struct to find a preceding comment with struct-level annotations
          let structPrev = node.previousSibling
          while (structPrev) {
            if (structPrev.type === 'comment') {
              const parsed = parseStructAnnotations(structPrev.text)
              if (parsed)
                context.structMeta[name] = parsed
              break
            }
            if (structPrev.type !== 'comment')
              break
            structPrev = structPrev.previousSibling
          }
          break
        }
        case 'function_definition': {
          const { type: returnType, name, params } = getGeneratorReturn(processDeclaration(
            node.childForFieldName('type')!,
            node.childForFieldName('declarator')!,
            context,
            mem,
          ))
          const body = node.childForFieldName('body')!

          context.functions[name] = {
            returnType,
            params: params!,
            body,
          }
          break
        }
        case 'declaration': {
          const typeNode = node.childForFieldName('type')!
          for (const declarator of node.childrenForFieldName('declarator')) {
            const { type, name, value, identifier } = getGeneratorReturn(processDeclaration(
              typeNode,
              declarator,
              context,
              mem,
            ))
            let address: number
            if (typeof value === 'object' && (value.type === 'struct' || value.type === 'array')) {
              address = value.base
            }
            else {
              address = mem.alloc(type, 'global', value!)
            }
            context.globalEnv[name] = { type, address, declaration: identifier.startIndex }
            // Capture a `@viz-layout` comment directly above this file-scope
            // declaration (mirrors the function-body case in evaluate.ts).
            recordVarLayout(node, name, context)
          }
          break
        }
        case 'preproc_include':
        case 'using_declaration':
        case 'comment':
          break
        default:
          throw new Error(`Unsupported node type: ${node.type}`)
      }
    }
  }

  function step(): { done: boolean, breakpoint: boolean } {
    asserts(gen)
    context.trace.statement = []
    context.trace.step = []
    try {
      const done = !!gen.next().done
      const bp = !!context.hitBreakpoint
      context.hitBreakpoint = false
      if (done)
        finish()
      return { done, breakpoint: bp }
    }
    catch (e) {
      if (e instanceof InterpreterError && e.node)
        context.currentNode = e.node
      finish()
      throw e
    }
  }
}
