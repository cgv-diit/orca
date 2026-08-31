import { Storage } from '@google-cloud/storage'
import { createHash } from 'node:crypto'
import type { ApiConfig } from '../config.js'

export type ArtifactRateLimitRequest = {
  readonly limit: number
  readonly principal: string
  readonly route: string
  readonly windowMs: number
}

export type ArtifactRateLimitResult =
  | { readonly allowed: true; readonly remaining: number }
  | { readonly allowed: false; readonly retryAfterSeconds: number }

export interface ArtifactDistributedRateLimiter {
  consume(request: ArtifactRateLimitRequest): Promise<ArtifactRateLimitResult>
}

type Reservation = {
  readonly version: 1
  readonly route: string
  readonly windowStartedAt: number
  readonly windowEndsAt: number
  readonly count: number
}

type GcsRateLimiterOptions = {
  readonly maxCasAttempts?: number
  readonly now?: () => number
  readonly storage?: Storage
}

export const ARTIFACT_RATE_LIMIT_CAS_ATTEMPTS = 8
const ROUTE_PATTERN = /^[a-z0-9-]{1,64}$/

export class GcsArtifactDistributedRateLimiter implements ArtifactDistributedRateLimiter {
  private readonly maxCasAttempts: number
  private readonly now: () => number
  private readonly storage: Storage

  constructor(
    private readonly bucketName: string,
    options: GcsRateLimiterOptions = {}
  ) {
    this.maxCasAttempts = options.maxCasAttempts ?? ARTIFACT_RATE_LIMIT_CAS_ATTEMPTS
    this.now = options.now ?? Date.now
    this.storage = options.storage ?? new Storage()
  }

  async consume(request: ArtifactRateLimitRequest): Promise<ArtifactRateLimitResult> {
    validateRequest(request)
    const now = this.now()
    const windowStartedAt = Math.floor(now / request.windowMs) * request.windowMs
    const windowEndsAt = windowStartedAt + request.windowMs
    const objectName = reservationObjectName(request.route, windowStartedAt, request.principal)
    const bucket = this.storage.bucket(this.bucketName)

    for (let attempt = 0; attempt < this.maxCasAttempts; attempt += 1) {
      const file = bucket.file(objectName)
      let generation: string
      try {
        const [metadata] = await file.getMetadata()
        if (!metadata.generation) {
          throw new Error('Artifact rate limit reservation has no generation.')
        }
        generation = String(metadata.generation)
      } catch (error) {
        if (!isGcsError(error, 404)) {
          throw error
        }
        const created = await this.trySave(
          objectName,
          reservation(request.route, windowStartedAt, windowEndsAt, 1),
          0
        )
        if (created) {
          return { allowed: true, remaining: request.limit - 1 }
        }
        continue
      }

      let current: Reservation
      try {
        const [buffer] = await bucket.file(objectName, { generation }).download()
        current = parseReservation(buffer, request.route, windowStartedAt, windowEndsAt)
      } catch (error) {
        if (isGcsError(error, 404)) {
          continue
        }
        throw error
      }
      if (current.count >= request.limit) {
        return {
          allowed: false,
          retryAfterSeconds: Math.max(1, Math.ceil((windowEndsAt - now) / 1_000))
        }
      }
      if (
        await this.trySave(
          objectName,
          { ...current, count: current.count + 1 },
          generation
        )
      ) {
        return { allowed: true, remaining: request.limit - current.count - 1 }
      }
    }

    throw new Error('Artifact rate limit reservation exceeded its retry budget.')
  }

  private async trySave(
    objectName: string,
    value: Reservation,
    expectedGeneration: string | number
  ): Promise<boolean> {
    try {
      await this.storage
        .bucket(this.bucketName)
        .file(objectName)
        .save(`${JSON.stringify(value)}\n`, {
          contentType: 'application/json; charset=utf-8',
          resumable: false,
          preconditionOpts: { ifGenerationMatch: expectedGeneration }
        })
      return true
    } catch (error) {
      if (isGcsError(error, 412)) {
        return false
      }
      throw error
    }
  }
}

class LocalArtifactDistributedRateLimiter implements ArtifactDistributedRateLimiter {
  async consume(request: ArtifactRateLimitRequest): Promise<ArtifactRateLimitResult> {
    return { allowed: true, remaining: request.limit - 1 }
  }
}

class UnavailableArtifactDistributedRateLimiter implements ArtifactDistributedRateLimiter {
  async consume(): Promise<ArtifactRateLimitResult> {
    throw new Error('Artifact distributed rate limiting requires a storage bucket.')
  }
}

export function createArtifactDistributedRateLimiter(
  config: ApiConfig
): ArtifactDistributedRateLimiter {
  return config.artifactBucket
    ? new GcsArtifactDistributedRateLimiter(config.artifactBucket)
    : config.environment === 'local'
      ? new LocalArtifactDistributedRateLimiter()
      : new UnavailableArtifactDistributedRateLimiter()
}

function reservation(
  route: string,
  windowStartedAt: number,
  windowEndsAt: number,
  count: number
): Reservation {
  return { version: 1, route, windowStartedAt, windowEndsAt, count }
}

function reservationObjectName(route: string, windowStartedAt: number, principal: string): string {
  const principalKey = createHash('sha256').update(principal).digest('hex')
  return `rate-limits/artifacts/${route}/${windowStartedAt}/${principalKey}.json`
}

function parseReservation(
  buffer: Buffer,
  route: string,
  windowStartedAt: number,
  windowEndsAt: number
): Reservation {
  let parsed: Partial<Reservation>
  try {
    parsed = JSON.parse(buffer.toString('utf8')) as Partial<Reservation>
  } catch {
    throw new Error('Artifact rate limit reservation is not valid JSON.')
  }
  if (
    parsed.version !== 1 ||
    parsed.route !== route ||
    parsed.windowStartedAt !== windowStartedAt ||
    parsed.windowEndsAt !== windowEndsAt ||
    !Number.isSafeInteger(parsed.count) ||
    Number(parsed.count) < 1
  ) {
    throw new Error('Artifact rate limit reservation is invalid.')
  }
  return parsed as Reservation
}

function validateRequest(request: ArtifactRateLimitRequest): void {
  if (
    !ROUTE_PATTERN.test(request.route) ||
    !request.principal ||
    !Number.isSafeInteger(request.limit) ||
    request.limit < 1 ||
    !Number.isSafeInteger(request.windowMs) ||
    request.windowMs < 1
  ) {
    throw new Error('Artifact rate limit request is invalid.')
  }
}

function isGcsError(error: unknown, code: number): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    Number(error.code) === code
  )
}
