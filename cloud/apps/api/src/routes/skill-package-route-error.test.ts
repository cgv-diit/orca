import type { FastifyReply, FastifyRequest } from 'fastify'
import { describe, expect, it, vi } from 'vitest'
import { SkillPackageApiError } from '../skills/skill-package-service.js'
import { sendSkillPackageRouteError } from './skill-package-route-error.js'

function fixture() {
  const warn = vi.fn()
  const send = vi.fn((value) => value)
  const reply = {
    header: vi.fn().mockReturnThis(),
    code: vi.fn().mockReturnValue({ send })
  } as unknown as FastifyReply
  const request = {
    method: 'POST',
    routeOptions: { url: '/v1/skill-packages/uploads/:uploadId/finalize' },
    server: { log: { warn } }
  } as unknown as FastifyRequest
  return { request, reply, warn, send }
}

describe('sendSkillPackageRouteError', () => {
  it('logs only bounded route labels for expected API failures', () => {
    const { request, reply, warn, send } = fixture()
    sendSkillPackageRouteError(
      request,
      reply,
      new SkillPackageApiError(503, 'skill_finalize_saturated', 'Try again soon.')
    )

    expect(warn).toHaveBeenCalledWith({
      event: 'orca_skill_api_error',
      route: '/v1/skill-packages/uploads/:uploadId/finalize',
      method: 'POST',
      statusCode: 503,
      errorCategory: 'skill_finalize_saturated'
    })
    expect(send).toHaveBeenCalledWith({
      code: 'skill_finalize_saturated',
      message: 'Try again soon.'
    })
  })

  it('does not log raw errors, paths, policies, grants, or credentials', () => {
    const { request, reply, warn } = fixture()
    const privateError = new Error(
      '/private/SKILL.md policy=signed grant=https://storage.test/private token=secret'
    )
    sendSkillPackageRouteError(request, reply, privateError)

    const serialized = JSON.stringify(warn.mock.calls)
    expect(serialized).toContain('skill_package_request_failed')
    expect(serialized).not.toContain(privateError.message)
  })

  it.each([
    new Error('connect ETIMEDOUT'),
    new Error('database connection failed'),
    new Error('GCS request timed out'),
    new Error('skill_package_signing_failed')
  ])('maps unknown infrastructure failures to 500', (error) => {
    const { request, reply, warn, send } = fixture()

    sendSkillPackageRouteError(request, reply, error)

    expect(reply.code).toHaveBeenCalledWith(500)
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ statusCode: 500, errorCategory: 'skill_package_request_failed' })
    )
    expect(send).toHaveBeenCalledWith({
      code: 'skill_package_request_failed',
      message: 'The skill package request failed.'
    })
  })

  it.each([
    ['skill_package_not_found', 404],
    ['skill_idempotency_key_reused', 400],
    ['skill_package_manifest_invalid', 400],
    ['skill_share_count_quota_exceeded', 400],
    ['skill_share_revoked', 409]
  ])('preserves enumerated domain error %s as %i', (code, statusCode) => {
    const { request, reply, send } = fixture()

    sendSkillPackageRouteError(request, reply, new Error(code))

    expect(reply.code).toHaveBeenCalledWith(statusCode)
    expect(send).toHaveBeenCalledWith({
      code,
      message: 'The skill package request failed.'
    })
  })
})
