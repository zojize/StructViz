// test/adapters/mips-subset.test.ts
import { describe, expect, it } from 'vitest'
import { ref } from 'vue'
import { useMipsSubsetAdapter } from '../../src/composables/adapters/mips-subset'
import { useMipsInterpreter } from '../../src/composables/mips'

describe('mipsSubsetAdapter', () => {
  it('reports id, contract version, and MIPS features', () => {
    const source = ref('')
    const mips = useMipsInterpreter(source)
    const adapter = useMipsSubsetAdapter(mips)
    expect(adapter.id).toBe('mips-subset')
    expect(adapter.contractVersion).toBe(1)
    expect(adapter.features.semanticClass).toBe('byte-addressable')
    expect(adapter.features.byteLevelMemory).toBe(true)
    expect(adapter.features.registers).toBe(true)
    expect(adapter.features.sourceLocations).toBe(true)
  })

  it('starts halted before init', () => {
    const source = ref('')
    const mips = useMipsInterpreter(source)
    const adapter = useMipsSubsetAdapter(mips)
    expect(adapter.state.halted).toBe(true)
  })

  it('init + run-to-completion on sum 1..10 prints 55 and halts', () => {
    const source = ref(`
      li $t0, 1
      li $t1, 0
      li $t2, 10
      loop:
        slt $t3, $t2, $t0
        bne $t3, $zero, done
        add $t1, $t1, $t0
        addi $t0, $t0, 1
        j loop
      done:
        move $a0, $t1
        li $v0, 1
        syscall
        li $v0, 10
        syscall
    `)
    const mips = useMipsInterpreter(source)
    const adapter = useMipsSubsetAdapter(mips)
    adapter.init()
    let n = 0
    while (!adapter.state.halted && n < 1000) {
      adapter.step()
      n++
    }
    expect(adapter.state.halted).toBe(true)
    expect(adapter.state.stdout).toBe('55')
    expect(adapter.recentEvents.value.some(e => e.kind === 'halt')).toBe(true)
  })

  it('query.readRegister returns the live register value', () => {
    const source = ref(`li $t0, 42\nli $v0, 10\nsyscall`)
    const mips = useMipsInterpreter(source)
    const adapter = useMipsSubsetAdapter(mips)
    adapter.init()
    adapter.step() // li $t0, 42
    expect(adapter.query.readRegister('$t0')).toBe(42)
  })

  it('init captures parse errors as adapter error', () => {
    const source = ref('frob $t0, $t1, $t2')
    const mips = useMipsInterpreter(source)
    const adapter = useMipsSubsetAdapter(mips)
    adapter.init()
    expect(adapter.state.halted).toBe(true)
    expect(adapter.state.error?.kind).toBe('parse')
    expect(adapter.state.error?.message).toMatch(/unknown opcode/i)
    expect(adapter.recentEvents.value.some(e => e.kind === 'error')).toBe(true)
  })

  it('reset returns to halted with empty event log', () => {
    const source = ref(`li $t0, 1\nli $v0, 10\nsyscall`)
    const mips = useMipsInterpreter(source)
    const adapter = useMipsSubsetAdapter(mips)
    adapter.init()
    adapter.step()
    expect(adapter.recentEvents.value.length).toBeGreaterThan(0)
    adapter.reset()
    expect(adapter.state.halted).toBe(true)
    expect(adapter.recentEvents.value.length).toBe(0)
  })
})
