import type { AdapterHandle, ExecutionHistory } from '../../src/language-support/contract/adapter'
import type { LanguageDefinition } from '../../src/language-support/definition'
import { describe, expect, it, vi } from 'vitest'
import { effectScope, shallowRef, watch } from 'vue'
import { createSession } from '../../src/language-support/session'
import { useLanguageSession } from '../../src/language-support/useLanguageSession'

function delayedDefinition(id: string, history?: ExecutionHistory) {
  let resolve!: () => void
  let reject!: (reason: Error) => void
  const ready = new Promise<void>((yes, no) => {
    resolve = yes
    reject = no
  })
  const adapter: AdapterHandle = {
    id,
    contractVersion: 3,
    history,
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
  it('jumps in both directions within the retained range and ignores invalid destinations', async () => {
    const position = shallowRef(57)
    const seek = vi.fn((step: number) => {
      position.value = step
    })
    const trace = delayedDefinition('trace', {
      firstStep: 50,
      lastStep: 60,
      get position() { return position.value },
      seek,
    })
    const scope = effectScope()
    const host = scope.run(() => useLanguageSession(shallowRef(trace.definition), shallowRef(''), () => false))!
    await host.seek(51)
    expect(seek).not.toHaveBeenCalled()
    trace.resolve()
    await host.whenReady(() => {})
    const queued = host.whenReady(trace.adapter.step)
    await host.seek(50)
    await queued
    expect(trace.adapter.step).not.toHaveBeenCalled()
    expect(host.canStepBack.value).toBe(false)
    await host.seek(60)
    expect(position.value).toBe(60)
    for (const target of [49, 50.5, Number.NaN, 60, 61]) await host.seek(target)
    expect(seek.mock.calls.map(([step]) => step)).toEqual([50, 60])
    expect(host.seeking.value).toBe(false)
    expect(host.pendingStep.value).toBeUndefined()
    scope.stop()
    await host.seek(51)
    expect(seek).toHaveBeenCalledTimes(2)
  })

  it('replaces an in-flight seek and lets the user return to the currently displayed step', async () => {
    const seek = vi.fn((_step: number, signal?: AbortSignal) => new Promise<void>((_, reject) => {
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
    }))
    const trace = delayedDefinition('trace', { firstStep: 0, position: 42, lastStep: 100, seek })
    const scope = effectScope()
    const host = scope.run(() => useLanguageSession(shallowRef(trace.definition), shallowRef(''), () => false))!
    trace.resolve()
    await host.whenReady(() => {})
    const first = host.seek(7)
    expect(host.pendingStep.value).toBe(7)
    const second = host.seek(85)
    await first
    expect(seek.mock.calls[0][1]?.aborted).toBe(true)
    expect(host.pendingStep.value).toBe(85)
    await host.seek(85)
    await host.seek(110)
    expect(seek).toHaveBeenCalledTimes(2)
    expect(host.seeking.value).toBe(true)
    await host.seek(42)
    await second
    expect(seek.mock.calls[1][1]?.aborted).toBe(true)
    expect(host.pendingStep.value).toBeUndefined()
    expect(host.canStepBack.value).toBe(true)
    scope.stop()
  })

  it('cancels a slow seek on language switch and keeps the new session independent', async () => {
    const seek = vi.fn((_step: number, signal?: AbortSignal) => new Promise<void>((_, reject) => {
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
    }))
    const trace = delayedDefinition('trace', { firstStep: 0, position: 3, lastStep: 3, seek })
    const next = delayedDefinition('next')
    const definition = shallowRef(trace.definition)
    const scope = effectScope()
    const host = scope.run(() => useLanguageSession(definition, shallowRef(''), () => false))!
    trace.resolve()
    await host.whenReady(() => {})
    const replay = host.stepBack()
    expect(host.seeking.value).toBe(true)
    expect(host.canStepBack.value).toBe(false)
    host.stepBack()
    expect(seek).toHaveBeenCalledOnce()
    await host.whenReady(trace.adapter.step)
    expect(trace.adapter.step).not.toHaveBeenCalled()
    definition.value = next.definition
    expect(seek.mock.calls[0][1]?.aborted).toBe(true)
    expect(host.seeking.value).toBe(false)
    next.resolve()
    await host.whenReady(next.adapter.step)
    expect(next.adapter.step).toHaveBeenCalledOnce()
    await replay
    expect(host.adapter.value).toBe(next.adapter)
    scope.stop()
  })

  it('steps back within a retained window without assuming a particular runtime or store', async () => {
    const position = shallowRef(52)
    const seek = vi.fn((step: number) => {
      position.value = step
    })
    const trace = delayedDefinition('trace', {
      firstStep: 50,
      lastStep: 60,
      get position() { return position.value },
      seek,
    })
    const forwardOnly = delayedDefinition('forward-only')
    const definition = shallowRef(trace.definition)
    const scope = effectScope()
    const host = scope.run(() => useLanguageSession(definition, shallowRef(''), () => false))!
    expect(host.canStepBack.value).toBe(false)
    host.stepBack()
    expect(seek).not.toHaveBeenCalled()
    trace.resolve()
    await host.whenReady(() => {})
    expect(host.canStepBack.value).toBe(true)
    const pending = host.whenReady(trace.adapter.step)
    host.stepBack()
    await pending
    expect(trace.adapter.step).not.toHaveBeenCalled()
    expect(position.value).toBe(51)
    host.stepBack()
    expect(position.value).toBe(50)
    expect(host.canStepBack.value).toBe(false)
    host.stepBack()
    expect(seek).toHaveBeenCalledTimes(2)
    definition.value = forwardOnly.definition
    forwardOnly.resolve()
    await host.whenReady(() => {})
    expect(host.canStepBack.value).toBeNull()
    host.stepBack()
    await host.seek(51)
    expect(host.pendingStep.value).toBeUndefined()
    expect(seek).toHaveBeenCalledTimes(2)
    scope.stop()
  })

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
