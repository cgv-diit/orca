import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadConfig } from '../config.js'
import type { SkillPackageRuntime } from './skill-package-runtime.js'
import { SkillRuntimeReadiness } from './skill-runtime-readiness.js'

const observer = () => ({
  initializing: vi.fn(),
  ready: vi.fn(),
  unavailable: vi.fn()
})

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

function runtime(): SkillPackageRuntime {
  return {
    service: {} as SkillPackageRuntime['service'],
    close: vi.fn(async () => undefined)
  }
}

afterEach(() => vi.useRealTimers())

describe('SkillRuntimeReadiness', () => {
  it('coalesces concurrent initialization requests', async () => {
    const pending = deferred<SkillPackageRuntime>()
    const factory = vi.fn(() => pending.promise)
    const readiness = new SkillRuntimeReadiness(loadConfig(), factory, observer())

    const first = readiness.getRuntime()
    const second = readiness.getRuntime()
    expect(first).toBe(second)
    await vi.waitFor(() => expect(factory).toHaveBeenCalledOnce())
    const expected = runtime()
    pending.resolve(expected)

    await expect(Promise.all([first, second])).resolves.toEqual([expected, expected])
    expect(readiness.snapshot()).toEqual({ status: 'ready', attempt: 1 })
    await readiness.close()
  })

  it('applies bounded retry backoff and recovers after a rejection', async () => {
    let now = 100
    const expected = runtime()
    const factory = vi
      .fn()
      .mockRejectedValueOnce(new Error('private database address'))
      .mockResolvedValue(expected)
    const readiness = new SkillRuntimeReadiness(loadConfig(), factory, observer(), undefined, {
      retryDelayMs: 50,
      now: () => now
    })

    await expect(readiness.getRuntime()).rejects.toMatchObject({
      statusCode: 503,
      code: 'skill_runtime_unavailable'
    })
    await expect(readiness.getRuntime()).rejects.toMatchObject({ statusCode: 503 })
    expect(factory).toHaveBeenCalledOnce()

    now = 150
    await expect(readiness.getRuntime()).resolves.toBe(expected)
    expect(factory).toHaveBeenCalledTimes(2)
    await readiness.close()
  })

  it('bounds caller waiting and closes a late runtime cleanly', async () => {
    vi.useFakeTimers()
    const pending = deferred<SkillPackageRuntime>()
    const lateRuntime = runtime()
    const readiness = new SkillRuntimeReadiness(loadConfig(), () => pending.promise, observer(), undefined, {
      initializationTimeoutMs: 20
    })

    const initialization = readiness.getRuntime()
    const timedOut = expect(initialization).rejects.toMatchObject({ statusCode: 503 })
    await vi.advanceTimersByTimeAsync(20)
    await timedOut

    await readiness.close()
    pending.resolve(lateRuntime)
    await vi.advanceTimersByTimeAsync(0)
    expect(lateRuntime.close).toHaveBeenCalledOnce()
    expect(readiness.snapshot().status).toBe('closed')
  })

  it('waits for a timed-out factory to settle before retrying', async () => {
    vi.useFakeTimers()
    let now = 100
    const first = deferred<SkillPackageRuntime>()
    const recovered = runtime()
    const factory = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue(recovered)
    const readiness = new SkillRuntimeReadiness(loadConfig(), factory, observer(), undefined, {
      initializationTimeoutMs: 20,
      retryDelayMs: 10,
      now: () => now
    })

    const timedOut = expect(readiness.getRuntime()).rejects.toMatchObject({ statusCode: 503 })
    await vi.advanceTimersByTimeAsync(20)
    await timedOut
    await expect(readiness.getRuntime()).rejects.toMatchObject({ statusCode: 503 })

    now = 110
    await expect(readiness.getRuntime()).rejects.toMatchObject({ statusCode: 503 })
    expect(factory).toHaveBeenCalledOnce()

    const staleRuntime = runtime()
    first.resolve(staleRuntime)
    await vi.advanceTimersByTimeAsync(0)
    expect(staleRuntime.close).toHaveBeenCalledOnce()

    await expect(readiness.getRuntime()).resolves.toBe(recovered)
    expect(factory).toHaveBeenCalledTimes(2)
    expect(readiness.snapshot()).toEqual({ status: 'ready', attempt: 2 })
    await readiness.close()
  })
})
