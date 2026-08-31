import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { loadConfig } from './config.js'
import { createServer } from './server.js'
import type { SkillPackageService } from './skills/skill-package-service.js'

const accessTokens = { verify: vi.fn(async () => ({ status: 'invalid' as const })) }
const rateLimiter = { consume: vi.fn(async () => ({ allowed: true as const, remaining: 1 })) }
let app: FastifyInstance | undefined

afterEach(async () => {
  await app?.close()
  app = undefined
})

describe('skill package runtime composition', () => {
  it('does not construct or expose skill sharing while disabled', async () => {
    const factory = vi.fn()
    app = await createServer(
      loadConfig({ ORCA_LOG_LEVEL: 'silent' }),
      accessTokens,
      rateLimiter,
      factory
    )

    expect(factory).not.toHaveBeenCalled()
    const response = await app.inject({ method: 'POST', url: '/v1/skill-packages/uploads' })
    expect(response.statusCode).toBe(404)
  })

  it('registers routes and closes the isolated runtime while enabled', async () => {
    const close = vi.fn(async () => undefined)
    const factory = vi.fn(async () => ({
      service: {} as SkillPackageService,
      close
    }))
    app = await createServer(
      loadConfig({ ORCA_LOG_LEVEL: 'silent', ORCA_SKILL_SHARING_ENABLED: 'true' }),
      accessTokens,
      rateLimiter,
      factory
    )

    expect(factory).toHaveBeenCalledOnce()
    expect(factory).toHaveBeenCalledWith(
      expect.objectContaining({ skillSharingEnabled: true }),
      { failed: expect.any(Function) }
    )
    const response = await app.inject({ method: 'POST', url: '/v1/skill-packages/uploads' })
    expect(response.statusCode).toBe(401)
    await app.close()
    app = undefined
    expect(close).toHaveBeenCalledOnce()
  })

  it('serves artifacts and health while skill initialization fails', async () => {
    const factory = vi.fn(async () => {
      throw new Error('connect ETIMEDOUT postgresql://private-host')
    })
    app = await createServer(
      loadConfig({ ORCA_LOG_LEVEL: 'silent', ORCA_SKILL_SHARING_ENABLED: 'true' }),
      accessTokens,
      rateLimiter,
      factory,
      undefined,
      { retryDelayMs: 0 }
    )
    await vi.waitFor(() => expect(factory).toHaveBeenCalledOnce())

    const [health, artifacts, skills] = await Promise.all([
      app.inject({ method: 'GET', url: '/health' }),
      app.inject({ method: 'GET', url: '/v1/artifacts' }),
      app.inject({ method: 'GET', url: '/v1/skill-shares/test-share' })
    ])
    const readiness = await app.inject({ method: 'GET', url: '/ready' })

    expect(health.statusCode).toBe(200)
    expect(readiness.statusCode).toBe(200)
    expect(readiness.json()).toMatchObject({
      ok: true,
      components: { artifacts: 'ready', skillPackages: 'unavailable' }
    })
    expect(artifacts.statusCode).toBe(401)
    expect(skills.statusCode).toBe(503)
    expect(skills.headers['retry-after']).toBe('5')
    expect(skills.json()).toEqual({
      code: 'skill_runtime_unavailable',
      message: 'Skill sharing is temporarily unavailable.'
    })
  })

  it('recovers skill routes after a failed initialization without restarting', async () => {
    let now = 0
    const service = {
      consumeAnonymousRateLimit: vi.fn(async () => true),
      resolveShare: vi.fn(async () => null)
    } as unknown as SkillPackageService
    const close = vi.fn(async () => undefined)
    const factory = vi
      .fn()
      .mockRejectedValueOnce(new Error('database unavailable'))
      .mockResolvedValue({ service, close })
    app = await createServer(
      loadConfig({ ORCA_LOG_LEVEL: 'silent', ORCA_SKILL_SHARING_ENABLED: 'true' }),
      accessTokens,
      rateLimiter,
      factory,
      undefined,
      { retryDelayMs: 10, now: () => now }
    )
    await vi.waitFor(() => expect(factory).toHaveBeenCalledOnce())

    const unavailable = await app.inject({ method: 'GET', url: '/v1/skill-shares/test-share' })
    now = 10
    const recovered = await app.inject({ method: 'GET', url: '/v1/skill-shares/test-share' })

    expect(unavailable.statusCode).toBe(503)
    expect(recovered.statusCode).toBe(404)
    expect(factory).toHaveBeenCalledTimes(2)
    expect(service.resolveShare).toHaveBeenCalledWith('test-share')
    expect((await app.inject({ method: 'GET', url: '/ready' })).json()).toMatchObject({
      components: { artifacts: 'ready', skillPackages: 'ready' }
    })
  })

  it('migrates the configured database without exposing disabled routes', async () => {
    const runtimeFactory = vi.fn()
    const migrateDatabase = vi.fn(async () => undefined)
    app = await createServer(
      loadConfig({
        ORCA_LOG_LEVEL: 'silent',
        ORCA_SKILLS_DATABASE_URL: 'postgresql://localhost/orca_skills'
      }),
      accessTokens,
      rateLimiter,
      runtimeFactory,
      migrateDatabase
    )

    expect(migrateDatabase).toHaveBeenCalledWith('postgresql://localhost/orca_skills', {
      failed: expect.any(Function)
    })
    expect(runtimeFactory).not.toHaveBeenCalled()
    const response = await app.inject({ method: 'POST', url: '/v1/skill-packages/uploads' })
    expect(response.statusCode).toBe(404)
  })
})
