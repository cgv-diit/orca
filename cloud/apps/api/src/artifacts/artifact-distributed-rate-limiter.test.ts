import type { Storage } from '@google-cloud/storage'
import { beforeEach, describe, expect, it } from 'vitest'
import { loadConfig } from '../config.js'
import {
  ARTIFACT_RATE_LIMIT_CAS_ATTEMPTS,
  GcsArtifactDistributedRateLimiter,
  createArtifactDistributedRateLimiter,
  type ArtifactRateLimitRequest
} from './artifact-distributed-rate-limiter.js'

type StoredObject = { readonly body: Buffer; readonly generation: string }

class FakeStorage {
  readonly downloads: Array<{ name: string; generation?: string }> = []
  readonly objects = new Map<string, StoredObject>()
  readonly saves: Array<{ name: string; expectedGeneration: string | number }> = []
  failMetadataWith: unknown = null
  forcePreconditionFailures = false
  private nextGeneration = 1

  bucket() {
    return {
      file: (name: string, options?: { generation?: string }) => ({
        download: async () => {
          this.downloads.push({ name, generation: options?.generation })
          const object = this.objects.get(name)
          if (!object || (options?.generation && options.generation !== object.generation)) {
            throw { code: 404 }
          }
          return [Buffer.from(object.body)]
        },
        getMetadata: async () => {
          if (this.failMetadataWith) {
            throw this.failMetadataWith
          }
          const object = this.objects.get(name)
          if (!object) {
            throw { code: 404 }
          }
          return [{ generation: object.generation }]
        },
        save: async (data: string, saveOptions: { preconditionOpts: { ifGenerationMatch: string | number } }) => {
          const expectedGeneration = saveOptions.preconditionOpts.ifGenerationMatch
          this.saves.push({ name, expectedGeneration })
          const currentGeneration = this.objects.get(name)?.generation ?? '0'
          if (
            this.forcePreconditionFailures ||
            String(expectedGeneration) !== currentGeneration
          ) {
            throw { code: 412 }
          }
          const generation = String(this.nextGeneration++)
          this.objects.set(name, { body: Buffer.from(data), generation })
        }
      })
    }
  }
}

const BASE_REQUEST: ArtifactRateLimitRequest = {
  limit: 2,
  principal: 'user:usr_test',
  route: 'create',
  windowMs: 60 * 60 * 1_000
}

describe('GcsArtifactDistributedRateLimiter', () => {
  let fake: FakeStorage
  let now: number
  let limiter: GcsArtifactDistributedRateLimiter

  beforeEach(() => {
    fake = new FakeStorage()
    now = Date.UTC(2026, 7, 8, 12, 30)
    limiter = new GcsArtifactDistributedRateLimiter('private-artifacts', {
      now: () => now,
      storage: fake as unknown as Storage
    })
  })

  it('reserves atomically and denies at the distributed fixed-window limit', async () => {
    await expect(limiter.consume(BASE_REQUEST)).resolves.toEqual({ allowed: true, remaining: 1 })
    await expect(limiter.consume(BASE_REQUEST)).resolves.toEqual({ allowed: true, remaining: 0 })
    await expect(limiter.consume(BASE_REQUEST)).resolves.toEqual({
      allowed: false,
      retryAfterSeconds: 30 * 60
    })

    expect(fake.objects).toHaveLength(1)
    const [name, object] = [...fake.objects.entries()][0]!
    expect(name).toMatch(
      /^rate-limits\/artifacts\/create\/\d+\/[a-f0-9]{64}\.json$/
    )
    expect(name).not.toContain('usr_test')
    expect(JSON.parse(object.body.toString('utf8'))).toMatchObject({ count: 2, route: 'create' })
    expect(fake.downloads.every((download) => download.generation)).toBe(true)
    expect(fake.saves.map((save) => save.expectedGeneration)).toEqual([0, '1'])
  })

  it('isolates route, principal, and window keys', async () => {
    await limiter.consume(BASE_REQUEST)
    await limiter.consume({ ...BASE_REQUEST, route: 'delete' })
    await limiter.consume({ ...BASE_REQUEST, principal: 'user:usr_other' })
    now += BASE_REQUEST.windowMs
    await limiter.consume(BASE_REQUEST)

    expect(fake.objects).toHaveLength(4)
  })

  it('preserves every reservation across concurrent CAS races', async () => {
    const request = { ...BASE_REQUEST, limit: 6 }

    const results = await Promise.all(Array.from({ length: 6 }, () => limiter.consume(request)))

    expect(results.every((result) => result.allowed)).toBe(true)
    await expect(limiter.consume(request)).resolves.toMatchObject({ allowed: false })
    const stored = JSON.parse([...fake.objects.values()][0]!.body.toString('utf8'))
    expect(stored.count).toBe(6)
  })

  it('bounds repeated CAS conflicts and fails closed', async () => {
    fake.forcePreconditionFailures = true

    await expect(limiter.consume(BASE_REQUEST)).rejects.toThrow(/retry budget/)
    expect(fake.saves).toHaveLength(ARTIFACT_RATE_LIMIT_CAS_ATTEMPTS)
    expect(fake.objects).toHaveLength(0)
  })

  it('propagates storage failures instead of granting a request', async () => {
    fake.failMetadataWith = { code: 500, message: 'storage unavailable' }

    await expect(limiter.consume(BASE_REQUEST)).rejects.toMatchObject({ code: 500 })
    expect(fake.saves).toHaveLength(0)
  })

  it('rejects malformed persisted reservations', async () => {
    await limiter.consume(BASE_REQUEST)
    const [name, current] = [...fake.objects.entries()][0]!
    fake.objects.set(name, { ...current, body: Buffer.from('{"version":1,"count":0}') })

    await expect(limiter.consume(BASE_REQUEST)).rejects.toThrow(/reservation is invalid/)
  })

  it('fails closed when a deployed environment has no distributed storage', async () => {
    const missingStorageLimiter = createArtifactDistributedRateLimiter(
      loadConfig({ ORCA_ENV: 'production' })
    )

    await expect(missingStorageLimiter.consume(BASE_REQUEST)).rejects.toThrow(
      /requires a storage bucket/
    )
  })
})
