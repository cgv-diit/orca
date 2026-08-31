import { afterEach, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { mkdir, mkdtemp, readFile, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer as createApiServer } from './server.js'
import { loadConfig, type ApiConfig } from './config.js'
import type {
  ArtifactDistributedRateLimiter,
  ArtifactRateLimitRequest,
  ArtifactRateLimitResult
} from './artifacts/artifact-distributed-rate-limiter.js'
import type { ArtifactMetadata } from './artifacts/artifact-metadata.js'
import {
  artifactOwnerIndexFileName,
  artifactOwnerStorageKey
} from './artifacts/artifact-owner-index.js'

const ACCESS_TOKEN = 'test-access-token'
const OTHER_ACCESS_TOKEN = 'other-test-access-token'
const authHeaders = { authorization: `Bearer ${ACCESS_TOKEN}` }
const otherAuthHeaders = { authorization: `Bearer ${OTHER_ACCESS_TOKEN}` }

async function createServer(
  config: ApiConfig,
  artifactRateLimiter?: ArtifactDistributedRateLimiter
): Promise<FastifyInstance> {
  return createApiServer(config, {
    async verify(token) {
      if (token === ACCESS_TOKEN) {
        return {
          status: 'valid',
          claims: { userId: 'usr_test', profileId: 'prof_test', email: 'test@example.com' }
        }
      }
      if (token === OTHER_ACCESS_TOKEN) {
        return {
          status: 'valid',
          claims: { userId: 'usr_other', profileId: 'prof_other', email: 'other@example.com' }
        }
      }
      return { status: 'invalid' }
    }
  }, artifactRateLimiter)
}

let server: FastifyInstance | undefined

afterEach(async () => {
  if (server) {
    await server.close()
    server = undefined
  }
})

describe('createServer', () => {
  it('returns a useful root status', async () => {
    server = await createServer(loadConfig({ ORCA_ENV: 'staging', ORCA_LOG_LEVEL: 'silent' }))

    const response = await server.inject({ method: 'GET', url: '/' })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({
      ok: true,
      service: 'orca-cloud-api',
      environment: 'staging',
      endpoints: {
        health: '/health',
        artifactViewer: '/a/:slug'
      }
    })
  })

  it('serves the upload page on the share host root', async () => {
    server = await createServer(
      loadConfig({
        ORCA_ARTIFACT_MAX_BYTES: '10485760',
        ORCA_LOG_LEVEL: 'silent',
        ORCA_SHARE_BASE_URL: 'https://share.test',
        ORCA_SHARE_HOST_ALIASES: 'staging.share.test'
      })
    )

    const response = await server.inject({
      method: 'GET',
      url: '/',
      headers: { host: 'share.test' }
    })

    expect(response.statusCode).toBe(200)
    expect(response.headers['content-type']).toContain('text/html')
    expect(response.headers['content-security-policy']).toContain("connect-src 'self'")
    expect(response.body).toContain('Orca Artifacts Share')
    expect(response.body).toContain('Sign in with Orca')
    expect(response.body).toContain("fetchWithTimeout('/v1/artifacts'")

    const aliasResponse = await server.inject({
      method: 'GET',
      url: '/',
      headers: { host: 'staging.share.test' }
    })
    expect(aliasResponse.statusCode).toBe(200)
    expect(aliasResponse.headers['content-type']).toContain('text/html')
  })

  it('returns health status', async () => {
    server = await createServer(loadConfig({ ORCA_ENV: 'staging', ORCA_LOG_LEVEL: 'silent' }))

    const response = await server.inject({ method: 'GET', url: '/health' })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({
      ok: true,
      service: 'orca-cloud-api',
      environment: 'staging'
    })
  })

  it('advertises the temporary server-upload path on upload-grant', async () => {
    server = await createServer(
      loadConfig({
        ORCA_ARTIFACT_MAX_BYTES: '1234',
        ORCA_ARTIFACT_TTL_HOURS: '12',
        ORCA_LOG_LEVEL: 'silent'
      })
    )

    const anonymousResponse = await server.inject({
      method: 'POST',
      url: '/v1/artifacts/upload-grant'
    })
    expect(anonymousResponse.statusCode).toBe(401)

    const response = await server.inject({
      method: 'POST',
      url: '/v1/artifacts/upload-grant',
      headers: authHeaders
    })

    expect(response.statusCode).toBe(501)
    expect(response.json()).toMatchObject({
      code: 'direct_upload_not_implemented',
      limits: {
        maxBytes: 1234,
        ttlHours: 12
      }
    })
  })

  it('requires a valid Orca access token only for artifact writes', async () => {
    server = await createServer(
      loadConfig({
        ORCA_ARTIFACT_STORAGE_DIR: await tempStorageDir(),
        ORCA_LOG_LEVEL: 'silent'
      })
    )

    const anonymousCreateResponse = await server.inject({
      method: 'POST',
      url: '/v1/artifacts',
      payload: {
        content: '<h1>Hello</h1>',
        contentType: 'text/html'
      }
    })
    expect(anonymousCreateResponse.statusCode).toBe(401)
    expect(anonymousCreateResponse.json()).toMatchObject({
      code: 'invalid_access_token'
    })

    const createResponse = await server.inject({
      method: 'POST',
      url: '/v1/artifacts',
      headers: authHeaders,
      payload: {
        content: '<h1>Hello</h1>',
        contentType: 'text/html'
      }
    })
    expect(createResponse.statusCode).toBe(201)

    const slug = createResponse.json().artifact.slug as string
    const viewerResponse = await server.inject({ method: 'GET', url: `/a/${slug}` })
    expect(viewerResponse.statusCode).toBe(200)
    expect(viewerResponse.body).toContain('<iframe')
  })

  it('rejects encoded traversal artifact ids before storage reads', async () => {
    const storageDir = await tempStorageDir()
    const outsideDir = join(storageDir, 'outside')
    await mkdir(outsideDir, { recursive: true })
    await writeFile(
      join(outsideDir, 'metadata.json'),
      JSON.stringify({
        version: 1,
        slug: 'outside',
        title: null,
        originalFileName: 'outside.html',
        sourceContentType: 'text/html',
        renderedContentType: 'text/html',
        createdAt: '2026-08-07T00:00:00.000Z',
        updatedAt: '2026-08-07T00:00:00.000Z',
        expiresAt: '2099-08-07T00:00:00.000Z',
        byteSize: 16,
        editTokenHash: 'hash',
        deletedAt: null
      }),
      'utf8'
    )
    await writeFile(join(outsideDir, 'artifact.html'), '<h1>Outside</h1>', 'utf8')
    server = await createServer(
      loadConfig({ ORCA_ARTIFACT_STORAGE_DIR: storageDir, ORCA_LOG_LEVEL: 'silent' })
    )

    const responses = await Promise.all([
      server.inject({ method: 'GET', url: '/v1/artifacts/%2E%2E%2Foutside' }),
      server.inject({ method: 'GET', url: '/a/%2E%2E%2Foutside' }),
      server.inject({ method: 'GET', url: '/usercontent/%2E%2E%2Foutside/artifact.html' })
    ])

    for (const response of responses) {
      expect([400, 404]).toContain(response.statusCode)
      if (response.statusCode === 400 && response.headers['content-type']?.includes('json')) {
        expect(response.json()).toMatchObject({ code: 'invalid_artifact_id' })
      }
    }
  })

  it('returns 503 when artifact token verification is unavailable', async () => {
    server = await createApiServer(
      loadConfig({
        ORCA_ARTIFACT_STORAGE_DIR: await tempStorageDir(),
        ORCA_LOG_LEVEL: 'silent'
      }),
      {
        async verify() {
          return { status: 'unavailable' }
        }
      }
    )

    const response = await server.inject({
      method: 'GET',
      url: '/v1/artifacts',
      headers: authHeaders
    })

    expect(response.statusCode).toBe(503)
    expect(response.json()).toEqual({
      code: 'artifact_auth_unavailable',
      message: 'Artifact authentication is temporarily unavailable.'
    })
  })

  it('rejects artifact file names larger than a filesystem-safe UTF-8 bound', async () => {
    server = await createServer(
      loadConfig({
        ORCA_ARTIFACT_STORAGE_DIR: await tempStorageDir(),
        ORCA_LOG_LEVEL: 'silent'
      })
    )

    const response = await server.inject({
      method: 'POST',
      url: '/v1/artifacts',
      headers: authHeaders,
      payload: {
        content: '<h1>Hello</h1>',
        fileName: `${'é'.repeat(126)}.html`
      }
    })

    expect(response.statusCode).toBe(400)
    expect(response.json()).toMatchObject({ code: 'invalid_file_name' })
  })

  it('does not let a caller-supplied forwarded address bypass create limits', async () => {
    server = await createServer(
      loadConfig({
        ORCA_ARTIFACT_STORAGE_DIR: await tempStorageDir(),
        ORCA_LOG_LEVEL: 'silent'
      })
    )

    const statuses: number[] = []
    for (let attempt = 0; attempt < 11; attempt += 1) {
      const response = await server.inject({
        method: 'POST',
        url: '/v1/artifacts',
        headers: {
          ...authHeaders,
          'x-forwarded-for': `203.0.113.${attempt + 1}, 198.51.100.20, 192.0.2.30`
        },
        payload: {
          content: '<h1>Hello</h1>',
          fileName: 'artifact.html'
        }
      })
      statuses.push(response.statusCode)
    }

    expect(statuses.slice(0, 10)).toEqual(Array.from({ length: 10 }, () => 201))
    expect(statuses[10]).toBe(429)
  })

  it('enforces distributed limits by authenticated user and route', async () => {
    const requests: ArtifactRateLimitRequest[] = []
    const limiter = fakeRateLimiter((request) => {
      requests.push(request)
      return { allowed: false, retryAfterSeconds: 123 }
    })
    server = await createServer(
      loadConfig({
        ORCA_ARTIFACT_STORAGE_DIR: await tempStorageDir(),
        ORCA_LOG_LEVEL: 'silent'
      }),
      limiter
    )

    const response = await server.inject({
      method: 'POST',
      url: '/v1/artifacts',
      headers: authHeaders,
      payload: { content: '<h1>Blocked</h1>', fileName: 'blocked.html' }
    })

    expect(response.statusCode).toBe(429)
    expect(response.headers['retry-after']).toBe('123')
    expect(response.json()).toMatchObject({ code: 'artifact_rate_limited' })
    expect(requests).toEqual([
      expect.objectContaining({ principal: 'user:usr_test', route: 'create', limit: 10 })
    ])
  })

  it('fails closed when distributed rate-limit storage is unavailable', async () => {
    server = await createServer(
      loadConfig({
        ORCA_ARTIFACT_STORAGE_DIR: await tempStorageDir(),
        ORCA_LOG_LEVEL: 'silent'
      }),
      fakeRateLimiter(() => {
        throw new Error('storage unavailable')
      })
    )

    const response = await server.inject({
      method: 'POST',
      url: '/v1/artifacts',
      headers: authHeaders,
      payload: { content: '<h1>Blocked</h1>', fileName: 'blocked.html' }
    })

    expect(response.statusCode).toBe(503)
    expect(response.json()).toMatchObject({ code: 'artifact_rate_limit_unavailable' })
  })

  it('shares, views, updates, and deletes an HTML artifact', async () => {
    const distributedRequests: ArtifactRateLimitRequest[] = []
    server = await createServer(
      loadConfig({
        ORCA_ARTIFACT_STORAGE_DIR: await tempStorageDir(),
        ORCA_LOG_LEVEL: 'silent',
        ORCA_SHARE_BASE_URL: 'http://share.test',
        ORCA_SHARE_HOST_ALIASES: 'staging.share.test',
        ORCA_USERCONTENT_BASE_URL: 'http://usercontent.test'
      }),
      fakeRateLimiter((request) => {
        distributedRequests.push(request)
        return { allowed: true, remaining: request.limit - 1 }
      })
    )

    const createResponse = await server.inject({
      method: 'POST',
      url: '/v1/artifacts',
      headers: authHeaders,
      payload: {
        content: '<h1>Hello</h1>',
        contentType: 'text/html',
        fileName: 'mock.html',
        title: 'Mock'
      }
    })
    const createBody = createResponse.json()

    expect(createResponse.statusCode).toBe(201)
    expect(createBody.shareUrl).toMatch(/^http:\/\/share\.test\/a\//)
    expect(createBody.editToken).toMatch(/^ocet_/)
    expect(createBody.artifact).not.toHaveProperty('editTokenHash')
    expect(hoursUntil(createBody.artifact.expiresAt)).toBeGreaterThan(719)
    expect(hoursUntil(createBody.artifact.expiresAt)).toBeLessThanOrEqual(720)

    const slug = createBody.artifact.slug as string
    const viewerResponse = await server.inject({ method: 'GET', url: `/a/${slug}` })
    expect(viewerResponse.statusCode).toBe(200)
    expect(viewerResponse.body).toContain('Expires in ')
    expect(viewerResponse.body).toContain('id="reportButton"')
    expect(viewerResponse.body).toContain(`http://usercontent.test/usercontent/${slug}/artifact.html`)
    expect(viewerResponse.headers['content-security-policy']).toContain(
      "frame-src 'self' http://usercontent.test"
    )
    expect(viewerResponse.headers['content-security-policy']).toContain("connect-src 'self'")

    const embeddedViewerResponse = await server.inject({
      method: 'GET',
      url: `/a/${slug}?embed=1`
    })
    expect(embeddedViewerResponse.statusCode).toBe(200)
    expect(embeddedViewerResponse.body).toContain('<div class="shell embedded">')

    const reportResponse = await server.inject({
      method: 'POST',
      url: `/v1/artifacts/${slug}/report`,
      payload: {
        reason: 'viewer_report',
        details: 'looks unsafe'
      }
    })
    expect(reportResponse.statusCode).toBe(202)
    expect(reportResponse.json()).toEqual({ ok: true })

    const contentResponse = await server.inject({
      method: 'GET',
      url: `/usercontent/${slug}/artifact.html`,
      headers: { host: 'usercontent.test' }
    })
    expect(contentResponse.statusCode).toBe(200)
    expect(contentResponse.body).toContain('<h1>Hello</h1>')
    expect(contentResponse.headers['x-frame-options']).toBeUndefined()
    expect(contentResponse.headers['content-security-policy']).toBe(
      'sandbox allow-downloads allow-forms allow-modals allow-popups allow-scripts; ' +
        'frame-ancestors http://share.test http://staging.share.test'
    )

    const updateResponse = await server.inject({
      method: 'PUT',
      url: `/v1/artifacts/${slug}`,
      headers: { ...authHeaders, 'x-orca-edit-token': createBody.editToken },
      payload: {
        content: '<h1>Updated</h1>',
        contentType: 'text/html'
      }
    })
    expect(updateResponse.statusCode).toBe(200)

    const updatedContentResponse = await server.inject({
      method: 'GET',
      url: `/usercontent/${slug}/artifact.html`,
      headers: { host: 'usercontent.test' }
    })
    expect(updatedContentResponse.body).toContain('<h1>Updated</h1>')

    const deleteResponse = await server.inject({
      method: 'DELETE',
      url: `/v1/artifacts/${slug}`,
      headers: { ...authHeaders, 'x-orca-edit-token': createBody.editToken }
    })
    expect(deleteResponse.statusCode).toBe(204)

    const deletedViewerResponse = await server.inject({ method: 'GET', url: `/a/${slug}` })
    expect(deletedViewerResponse.statusCode).toBe(404)
    expect(deletedViewerResponse.headers['content-type']).toContain('text/html')
    expect(deletedViewerResponse.body).toContain('This artifact share link was deleted')
    expect(deletedViewerResponse.body).toContain('FAQ')
    expect(deletedViewerResponse.body).not.toContain('artifact_deleted')
    expect(
      distributedRequests.map((request) => [request.route, request.principal])
    ).toEqual([
      ['create', 'user:usr_test'],
      ['report', expect.stringMatching(/^ip:/)],
      ['update', 'user:usr_test'],
      ['delete', 'user:usr_test']
    ])
  })

  it('isolates raw user content from trusted artifact hosts', async () => {
    server = await createServer(
      loadConfig({
        ORCA_ARTIFACT_STORAGE_DIR: await tempStorageDir(),
        ORCA_LOG_LEVEL: 'silent',
        ORCA_SHARE_BASE_URL: 'https://share.test',
        ORCA_SHARE_HOST_ALIASES: 'staging.share.test',
        ORCA_USERCONTENT_BASE_URL: 'https://content.usercontent.test'
      })
    )

    const createResponse = await server.inject({
      method: 'POST',
      url: '/v1/artifacts',
      headers: { ...authHeaders, host: 'share.test' },
      payload: { content: '<script>window.pwned = true</script>', fileName: 'mock.html' }
    })
    const slug = createResponse.json().artifact.slug as string

    const trustedOriginContent = await server.inject({
      method: 'GET',
      url: `/usercontent/${slug}/artifact.html`,
      headers: { host: 'share.test' }
    })
    expect(trustedOriginContent.statusCode).toBe(404)

    const aliasOriginContent = await server.inject({
      method: 'GET',
      url: `/usercontent/${slug}/artifact.html`,
      headers: { host: 'staging.share.test' }
    })
    expect(aliasOriginContent.statusCode).toBe(404)

    const isolatedContent = await server.inject({
      method: 'GET',
      url: `/usercontent/${slug}/artifact.html`,
      headers: { host: 'content.usercontent.test' }
    })
    expect(isolatedContent.statusCode).toBe(200)
    expect(isolatedContent.body).toContain('window.pwned = true')
    expect(isolatedContent.headers['content-security-policy']).toContain('sandbox ')
    expect(isolatedContent.headers['content-security-policy']).not.toContain('allow-same-origin')

    for (const url of ['/', `/a/${slug}`, '/v1/artifacts', '/health']) {
      const response = await server.inject({
        method: 'GET',
        url,
        headers: { ...authHeaders, host: 'content.usercontent.test' }
      })
      expect(response.statusCode).toBe(404)
    }
  })

  it('lists artifacts for their owner and lets the owner delete without an edit token', async () => {
    server = await createServer(
      loadConfig({
        ORCA_ARTIFACT_STORAGE_DIR: await tempStorageDir(),
        ORCA_LOG_LEVEL: 'silent',
        ORCA_SHARE_BASE_URL: 'https://share.test'
      })
    )

    const anonymousList = await server.inject({ method: 'GET', url: '/v1/artifacts' })
    expect(anonymousList.statusCode).toBe(401)

    const createResponse = await server.inject({
      method: 'POST',
      url: '/v1/artifacts',
      headers: authHeaders,
      payload: {
        content: '# My artifact',
        fileName: 'artifact.md',
        title: 'My artifact'
      }
    })
    const createBody = createResponse.json()
    const slug = createBody.artifact.slug as string

    const otherList = await server.inject({
      method: 'GET',
      url: '/v1/artifacts',
      headers: otherAuthHeaders
    })
    expect(otherList.statusCode).toBe(200)
    expect(otherList.json()).toEqual({ artifacts: [] })

    const ownerList = await server.inject({
      method: 'GET',
      url: '/v1/artifacts',
      headers: authHeaders
    })
    expect(ownerList.statusCode).toBe(200)
    expect(ownerList.json().artifacts).toHaveLength(1)
    expect(ownerList.json().artifacts[0]).toMatchObject({
      artifact: { slug, title: 'My artifact' },
      shareUrl: `https://share.test/a/${slug}`
    })
    expect(ownerList.json().artifacts[0].artifact).not.toHaveProperty('ownerUserId')

    const otherUpdate = await server.inject({
      method: 'PUT',
      url: `/v1/artifacts/${slug}`,
      headers: { ...otherAuthHeaders, 'x-orca-edit-token': createBody.editToken },
      payload: { content: '# Stolen update', fileName: 'artifact.md' }
    })
    expect(otherUpdate.statusCode).toBe(403)

    const otherDelete = await server.inject({
      method: 'DELETE',
      url: `/v1/artifacts/${slug}`,
      headers: { ...otherAuthHeaders, 'x-orca-edit-token': createBody.editToken }
    })
    expect(otherDelete.statusCode).toBe(403)

    const ownerDelete = await server.inject({
      method: 'DELETE',
      url: `/v1/artifacts/${slug}`,
      headers: authHeaders
    })
    expect(ownerDelete.statusCode).toBe(204)

    const deletedList = await server.inject({
      method: 'GET',
      url: '/v1/artifacts',
      headers: authHeaders
    })
    expect(deletedList.json()).toEqual({ artifacts: [] })
  })

  it('deduplicates concurrent creates by owner and request digest', async () => {
    server = await createServer(
      loadConfig({
        ORCA_ARTIFACT_STORAGE_DIR: await tempStorageDir(),
        ORCA_LOG_LEVEL: 'silent',
        ORCA_SHARE_BASE_URL: 'https://share.test'
      })
    )
    const request = {
      method: 'POST' as const,
      url: '/v1/artifacts',
      headers: { ...authHeaders, 'idempotency-key': 'create-workflow-preview' },
      payload: { content: '<h1>Preview</h1>', fileName: 'preview.html' }
    }

    const [first, second] = await Promise.all([server.inject(request), server.inject(request)])

    expect(first.statusCode).toBe(201)
    expect(second.statusCode).toBe(201)
    expect(second.json()).toEqual(first.json())
    const list = await server.inject({ method: 'GET', url: '/v1/artifacts', headers: authHeaders })
    expect(list.json().artifacts).toHaveLength(1)
  })

  it('rejects idempotency-key reuse with another body but scopes keys by owner', async () => {
    server = await createServer(
      loadConfig({ ORCA_ARTIFACT_STORAGE_DIR: await tempStorageDir(), ORCA_LOG_LEVEL: 'silent' })
    )
    const headers = { ...authHeaders, 'idempotency-key': 'shared-client-key' }
    const first = await server.inject({
      method: 'POST',
      url: '/v1/artifacts',
      headers,
      payload: { content: '<h1>First</h1>', fileName: 'first.html' }
    })
    const mismatch = await server.inject({
      method: 'POST',
      url: '/v1/artifacts',
      headers,
      payload: { content: '<h1>Second</h1>', fileName: 'second.html' }
    })
    const otherOwner = await server.inject({
      method: 'POST',
      url: '/v1/artifacts',
      headers: { ...otherAuthHeaders, 'idempotency-key': 'shared-client-key' },
      payload: { content: '<h1>Second</h1>', fileName: 'second.html' }
    })

    expect(first.statusCode).toBe(201)
    expect(mismatch.statusCode).toBe(409)
    expect(mismatch.json()).toMatchObject({ code: 'idempotency_key_reused' })
    expect(otherOwner.statusCode).toBe(201)
    expect(otherOwner.json().artifact.slug).not.toBe(first.json().artifact.slug)
  })

  it('preserves legacy create behavior when Idempotency-Key is omitted', async () => {
    server = await createServer(
      loadConfig({ ORCA_ARTIFACT_STORAGE_DIR: await tempStorageDir(), ORCA_LOG_LEVEL: 'silent' })
    )
    const request = {
      method: 'POST' as const,
      url: '/v1/artifacts',
      headers: authHeaders,
      payload: { content: '<h1>Legacy client</h1>', fileName: 'legacy.html' }
    }

    const first = await server.inject(request)
    const second = await server.inject(request)

    expect(first.statusCode).toBe(201)
    expect(second.statusCode).toBe(201)
    expect(second.json().artifact.slug).not.toBe(first.json().artifact.slug)
  })

  it('keeps edit-token deletion for legacy artifacts without owner metadata', async () => {
    const storageDir = await tempStorageDir()
    server = await createServer(
      loadConfig({ ORCA_ARTIFACT_STORAGE_DIR: storageDir, ORCA_LOG_LEVEL: 'silent' })
    )
    const createResponse = await server.inject({
      method: 'POST',
      url: '/v1/artifacts',
      headers: authHeaders,
      payload: { content: '<h1>Legacy</h1>', fileName: 'legacy.html' }
    })
    const body = createResponse.json()
    const slug = body.artifact.slug as string
    const metadataPath = join(storageDir, 'artifacts', slug, 'metadata.json')
    const metadata = JSON.parse(await readFile(metadataPath, 'utf8')) as Record<string, unknown>
    await unlink(
      join(
        storageDir,
        'owners',
        artifactOwnerStorageKey('usr_test'),
        artifactOwnerIndexFileName(metadata as ArtifactMetadata)
      )
    )
    delete metadata.ownerUserId
    delete metadata.ownerProfileId
    delete metadata.ownerOrgId
    await writeFile(metadataPath, `${JSON.stringify(metadata, null, 2)}\n`, 'utf8')

    const listResponse = await server.inject({
      method: 'GET',
      url: '/v1/artifacts',
      headers: authHeaders
    })
    expect(listResponse.json()).toEqual({ artifacts: [] })

    const ownerDeleteWithoutToken = await server.inject({
      method: 'DELETE',
      url: `/v1/artifacts/${slug}`,
      headers: authHeaders
    })
    expect(ownerDeleteWithoutToken.statusCode).toBe(403)

    const tokenDelete = await server.inject({
      method: 'DELETE',
      url: `/v1/artifacts/${slug}`,
      headers: { ...authHeaders, 'x-orca-edit-token': body.editToken }
    })
    expect(tokenDelete.statusCode).toBe(204)
  })

  it('rejects oversize artifacts and invalid edit tokens', async () => {
    server = await createServer(
      loadConfig({
        ORCA_ARTIFACT_MAX_BYTES: '40',
        ORCA_ARTIFACT_STORAGE_DIR: await tempStorageDir(),
        ORCA_LOG_LEVEL: 'silent'
      })
    )

    const tooLargeResponse = await server.inject({
      method: 'POST',
      url: '/v1/artifacts',
      headers: authHeaders,
      payload: {
        content: '<h1>This artifact is larger than forty bytes.</h1>',
        contentType: 'text/html'
      }
    })
    expect(tooLargeResponse.statusCode).toBe(413)

    const createResponse = await server.inject({
      method: 'POST',
      url: '/v1/artifacts',
      headers: authHeaders,
      payload: {
        content: '<b>ok</b>',
        contentType: 'text/html'
      }
    })
    const slug = createResponse.json().artifact.slug as string

    const updateResponse = await server.inject({
      method: 'PUT',
      url: `/v1/artifacts/${slug}`,
      headers: { ...authHeaders, 'x-orca-edit-token': 'wrong' },
      payload: {
        content: '<b>bad</b>',
        contentType: 'text/html'
      }
    })
    expect(updateResponse.statusCode).toBe(403)
  })

  it('rejects unsupported artifact file types and MIME mismatches', async () => {
    server = await createServer(
      loadConfig({
        ORCA_ARTIFACT_STORAGE_DIR: await tempStorageDir(),
        ORCA_LOG_LEVEL: 'silent'
      })
    )

    const unsupportedFileResponse = await server.inject({
      method: 'POST',
      url: '/v1/artifacts',
      headers: authHeaders,
      payload: {
        content: 'plain text',
        contentType: 'text/plain',
        fileName: 'notes.txt'
      }
    })
    expect(unsupportedFileResponse.statusCode).toBe(415)
    expect(unsupportedFileResponse.json()).toMatchObject({
      code: 'unsupported_artifact_type'
    })

    const mismatchedTypeResponse = await server.inject({
      method: 'POST',
      url: '/v1/artifacts',
      headers: authHeaders,
      payload: {
        content: '# Markdown',
        contentType: 'text/html',
        fileName: 'notes.md'
      }
    })
    expect(mismatchedTypeResponse.statusCode).toBe(415)
  })
})

async function tempStorageDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'orca-cloud-artifacts-'))
}

function hoursUntil(expiresAt: string): number {
  return (Date.parse(expiresAt) - Date.now()) / (60 * 60 * 1000)
}

function fakeRateLimiter(
  consume: (request: ArtifactRateLimitRequest) => ArtifactRateLimitResult
): ArtifactDistributedRateLimiter {
  return { consume: async (request) => consume(request) }
}
