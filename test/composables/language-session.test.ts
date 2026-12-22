import type { AdapterHandle } from '../../src/language-support/contract/adapter'
import type { LanguageDefinition } from '../../src/language-support/definition'
import { describe, expect, it, vi } from 'vitest'
import { effectScope, shallowRef, watch } from 'vue'
import { createSession } from '../../src/language-support/session'
import { useLanguageSession } from '../../src/language-support/useLanguageSession'

function delayedDefinition(id: string) {
  let resolve!: () => void
  let reject!: (reason: Error) => void
  const ready = new Promise<void>((yes, no) => {
    resolve = yes
    reject = no
  })
  const adapter: AdapterHandle = {
    id,
    contractVersion: 3,
    state: { halted: true, pc: null, currentLocation: null, stdout: '', error: null },
    version: shallowRef(0),
    recentEvents: shallowRef([]),
    lastStep: shallowRef({ reads: [], writes: [], changes: [] }),
    memory: null,
    values: null,
    symbols: null,
    source: null,
    registers: null,
    disassembly: null,
    init: vi.fn(),
    step: vi.fn(() => ({ done: false, hitBreakpoint: false })),
    reset: vi.fn(),
    dispose: vi.fn(),
  }
  const sourceChanged = vi.fn()
  const disposeResources = vi.fn()
  const definition: LanguageDefinition = {
    id,
    displayName: id,
    editor: { language: id },
    templates: { defaultName: 'example', storageKey: id, sources: {}, categories: [] },
    createSession: code => createSession(() => {
      watch(code, sourceChanged, { flush: 'sync' })
      return { adapter, prepare: () => ready, dispose: disposeResources }
    }),
  }
  return { definition, adapter, resolve, reject, sourceChanged, disposeResources }
}

describe('language sessions', () => {
  it('waits for readiness before executing a requested action', async () => {
    const producer = delayedDefinition('test')
    const scope = effectScope()
    const host = scope.run(() => useLanguageSession(shallowRef(producer.definition), shallowRef(''), () => false))!
    const action = host.whenReady(() => host.adapter.value.step())
    expect(host.status.value).toBe('loading')
    expect(producer.adapter.step).not.toHaveBeenCalled()
    producer.resolve()
    await action
    expect(host.status.value).toBe('ready')
    expect(producer.adapter.step).toHaveBeenCalledOnce()
    scope.stop()
  })

  it('disposes the old session and ignores its delayed completion after switching', async () => {
    const first = delayedDefinition('first')
    const second = delayedDefinition('second')
    const definition = shallowRef(first.definition)
    const code = shallowRef('')
    const scope = effectScope()
    const host = scope.run(() => useLanguageSession(definition, code, () => false))!
    const action = host.whenReady(() => host.adapter.value.step())
    definition.value = second.definition
    code.value = 'new source'
    expect(first.adapter.dispose).toHaveBeenCalledOnce()
    expect(first.disposeResources).toHaveBeenCalledOnce()
    expect(first.sourceChanged).not.toHaveBeenCalled()
    expect(second.sourceChanged).toHaveBeenCalledOnce()
    first.resolve()
    await action
    expect(host.status.value).toBe('loading')
    expect(first.adapter.step).not.toHaveBeenCalled()
    expect(second.adapter.step).not.toHaveBeenCalled()
    second.resolve()
    await host.whenReady(() => host.adapter.value.step())
    expect(second.adapter.step).toHaveBeenCalledOnce()
    scope.stop()
  })

  it('publishes initialization errors and never runs queued actions', async () => {
    const producer = delayedDefinition('failure')
    const scope = effectScope()
    const host = scope.run(() => useLanguageSession(shallowRef(producer.definition), shallowRef(''), () => false))!
    const action = host.whenReady(() => host.adapter.value.step())
    producer.reject(new Error('grammar unavailable'))
    await action
    expect(host.status.value).toBe('error')
    expect(host.error.value).toBe('grammar unavailable')
    expect(producer.adapter.step).not.toHaveBeenCalled()
    scope.stop()
  })

  it('cancels pending actions on reset or pause and disposes once on scope exit', async () => {
    const producer = delayedDefinition('cancelled')
    const scope = effectScope()
    const host = scope.run(() => useLanguageSession(shallowRef(producer.definition), shallowRef(''), () => false))!
    const action = host.whenReady(() => host.adapter.value.step())
    host.cancelPending()
    producer.resolve()
    await action
    expect(producer.adapter.step).not.toHaveBeenCalled()
    scope.stop()
    scope.stop()
    expect(producer.adapter.dispose).toHaveBeenCalledOnce()
    expect(producer.disposeResources).toHaveBeenCalledOnce()
  })
})
