import type { ApiConfig } from '../config.js'
import { SkillPackageApiError } from './skill-package-service.js'
import type {
  SkillPackageRuntime,
  SkillPackageRuntimeFactory
} from './skill-package-runtime.js'
import type { SkillRuntimeObserver } from './skill-runtime-observability.js'

const DEFAULT_INITIALIZATION_TIMEOUT_MS = 10_000
const DEFAULT_RETRY_DELAY_MS = 1_000

export type SkillRuntimeReadinessStatus =
  | 'initializing'
  | 'ready'
  | 'unavailable'
  | 'closed'

export type SkillRuntimeReadinessSnapshot = {
  status: SkillRuntimeReadinessStatus
  attempt: number
}

export type SkillRuntimeReadinessOptions = {
  initializationTimeoutMs?: number
  retryDelayMs?: number
  now?: () => number
}

function unavailableError(): SkillPackageApiError {
  return new SkillPackageApiError(
    503,
    'skill_runtime_unavailable',
    'Skill sharing is temporarily unavailable.'
  )
}

function initializationTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number
): { promise: Promise<T>; cancel(): void } {
  let cancel = () => undefined
  const bounded = new Promise<T>((resolve, reject) => {
    let finished = false
    const timer = setTimeout(() => {
      if (finished) return
      finished = true
      reject(unavailableError())
    }, timeoutMs)
    timer.unref()
    cancel = () => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      reject(unavailableError())
    }
    promise.then(
      (value) => {
        if (finished) return
        finished = true
        clearTimeout(timer)
        resolve(value)
      },
      () => {
        if (finished) return
        finished = true
        clearTimeout(timer)
        reject(unavailableError())
      }
    )
  })
  return { promise: bounded, cancel: () => cancel() }
}

export class SkillRuntimeReadiness {
  private readonly initializationTimeoutMs: number
  private readonly retryDelayMs: number
  private readonly now: () => number
  private currentRuntime: SkillPackageRuntime | null = null
  private initialization: Promise<SkillPackageRuntime> | null = null
  private factorySettlement: Promise<void> | null = null
  private cancelInitialization: (() => void) | null = null
  private nextAttemptAt = 0
  private status: SkillRuntimeReadinessStatus = 'unavailable'
  private attempt = 0

  constructor(
    private readonly config: ApiConfig,
    private readonly factory: SkillPackageRuntimeFactory,
    private readonly observer: SkillRuntimeObserver,
    private readonly migrationObserver?: Parameters<SkillPackageRuntimeFactory>[1],
    options: SkillRuntimeReadinessOptions = {}
  ) {
    this.initializationTimeoutMs =
      options.initializationTimeoutMs ?? DEFAULT_INITIALIZATION_TIMEOUT_MS
    this.retryDelayMs = options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS
    this.now = options.now ?? Date.now
  }

  snapshot(): SkillRuntimeReadinessSnapshot {
    return { status: this.status, attempt: this.attempt }
  }

  warm(): void {
    void this.getRuntime().catch(() => undefined)
  }

  getRuntime(): Promise<SkillPackageRuntime> {
    if (this.status === 'closed') return Promise.reject(unavailableError())
    if (this.currentRuntime) return Promise.resolve(this.currentRuntime)
    if (this.initialization) return this.initialization
    if (this.factorySettlement) return Promise.reject(unavailableError())
    if (this.now() < this.nextAttemptAt) return Promise.reject(unavailableError())
    return this.initialize()
  }

  async close(): Promise<void> {
    if (this.status === 'closed') return
    this.status = 'closed'
    this.cancelInitialization?.()
    this.cancelInitialization = null
    const runtime = this.currentRuntime
    this.currentRuntime = null
    await runtime?.close()
  }

  private initialize(): Promise<SkillPackageRuntime> {
    this.attempt += 1
    const attempt = this.attempt
    let expired = false
    this.status = 'initializing'
    this.observer.initializing(attempt)

    const factoryResult = Promise.resolve().then(() =>
      this.factory(this.config, this.migrationObserver)
    )
    const settled = factoryResult.then(
      async (runtime) => {
        if (
          this.status === 'closed' ||
          expired ||
          attempt !== this.attempt ||
          this.currentRuntime
        ) {
          await runtime.close()
          throw unavailableError()
        }
        this.currentRuntime = runtime
        this.status = 'ready'
        this.observer.ready(attempt)
        return runtime
      },
      () => {
        if (!expired && this.status !== 'closed' && attempt === this.attempt) {
          this.nextAttemptAt = this.now() + this.retryDelayMs
          if (this.status === 'initializing') {
            this.status = 'unavailable'
            this.observer.unavailable(attempt, 'skill_runtime_initialization_failed')
          }
        }
        throw unavailableError()
      }
    )
    const factorySettlement = settled.then(
      () => undefined,
      () => undefined
    )
    this.factorySettlement = factorySettlement
    void factorySettlement.then(() => {
      if (this.factorySettlement === factorySettlement) {
        this.factorySettlement = null
      }
    })
    const deadline = initializationTimeout(settled, this.initializationTimeoutMs)
    const available = deadline.promise
    this.cancelInitialization = deadline.cancel
    this.initialization = available
    void available.then(
      () => this.clearInitialization(available),
      () => {
        expired = true
        this.clearInitialization(available)
        if (this.status !== 'closed' && attempt === this.attempt && !this.currentRuntime) {
          this.nextAttemptAt = this.now() + this.retryDelayMs
          if (this.status === 'initializing') {
            this.status = 'unavailable'
            this.observer.unavailable(attempt, 'skill_runtime_initialization_timeout')
          }
        }
      }
    )
    return available
  }

  private clearInitialization(initialization: Promise<SkillPackageRuntime>): void {
    if (this.initialization !== initialization) return
    this.initialization = null
    this.cancelInitialization = null
  }
}
