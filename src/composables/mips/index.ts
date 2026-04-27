// src/composables/mips/index.ts
import type { MaybeRefOrGetter } from 'vue'
import type { MemoryManager } from '../interpreter/memory'
import type { MipsContext } from './types'
import { reactive, readonly, ref, toValue } from 'vue'
import { createAddressSpace } from '../interpreter/memory'
import { stepMips } from './executor'
import { parseMips } from './parser'
import { MIPS_REGISTERS } from './registers'
import { MipsParseError } from './types'

export function useMipsInterpreter(source: MaybeRefOrGetter<string>) {
  const mem: MemoryManager = createAddressSpace()
  // Initialize the register file eagerly so the registers column in the byte
  // view renders even before the user clicks Run. Subsequent reset() calls
  // reinitialize idempotently.
  mem.initRegisters(MIPS_REGISTERS)
  const context = reactive<MipsContext>({
    program: undefined,
    pc: 0,
    halted: false,
    stdout: '',
    currentLine: undefined,
    memoryVersion: 0,
  })
  const isActive = ref(false)
  const error = ref<{ message: string, line?: number } | null>(null)

  function reset() {
    mem.reset()
    mem.initRegisters(MIPS_REGISTERS)
    context.program = undefined
    context.pc = 0
    context.halted = false
    context.stdout = ''
    context.currentLine = undefined
    context.memoryVersion = 0
    isActive.value = false
    error.value = null
  }

  function init() {
    reset()
    try {
      context.program = parseMips(toValue(source))
      isActive.value = true
      context.memoryVersion++
    }
    catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      const line = e instanceof MipsParseError ? e.line : undefined
      error.value = { message: msg, line }
    }
  }

  function step(): { done: boolean } {
    try {
      stepMips(context, mem)
      context.memoryVersion++
    }
    catch (e) {
      isActive.value = false
      const msg = e instanceof Error ? e.message : String(e)
      error.value = { message: msg }
      return { done: true }
    }
    if (context.halted)
      isActive.value = false
    return { done: context.halted }
  }

  return {
    context: readonly(context),
    memory: mem,
    init,
    step,
    reset,
    isActive: readonly(isActive),
    error: readonly(error),
  }
}
