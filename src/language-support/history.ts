import type { ExecutionHistory } from './contract/adapter'

export function canSeek(history: ExecutionHistory, target: number, signal?: AbortSignal) {
  return !signal?.aborted && Number.isSafeInteger(target)
    && target >= history.firstStep && target <= history.lastStep && target !== history.position
}

interface Replay {
  isCurrent: () => boolean
  /** Advance once and return whether the interpreter halted. */
  advance: (finalStep: boolean) => boolean
  publish: () => void
}

/** Run a private interpreter in short slices. Never expose intermediate steps. */
export function replayToStep(target: number, replay: Replay): void | Promise<void> {
  let position = 0
  function resume(): void | Promise<void> {
    // A reset or edit between slices may have released the syntax tree.
    if (!replay.isCurrent())
      return
    const deadline = performance.now() + 8
    while (position < target) {
      position++
      const halted = replay.advance(position === target)
      if (position === target)
        break
      if (halted)
        return
      if (performance.now() >= deadline)
        return new Promise<void>(resolve => setTimeout(resolve, 0)).then(resume)
    }
    replay.publish()
  }
  return resume()
}
