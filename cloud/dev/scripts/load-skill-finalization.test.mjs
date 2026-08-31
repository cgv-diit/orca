import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { runSkillFinalizationLoad } from './load-skill-finalization.mjs'

test('runs a bounded 30-skill finalization wave and cleans every package', async () => {
  const finalizationAttempts = new Map()
  const deleted = []
  const events = []
  const fetchImpl = async (value, init = {}) => {
    const url = new URL(value)
    if (url.pathname === '/v1/skill-packages/uploads') {
      const index = Number(JSON.parse(init.body).expectedCompressedBytes) - 1
      return Response.json(
        {
          upload: {
            id: `upload_${index}`,
            policy: {
              url: `https://storage.googleapis.com/upload_${index}`,
              fields: { key: `upload_${index}` }
            }
          }
        },
        { status: 201 }
      )
    }
    if (url.hostname === 'storage.googleapis.com') {
      return new Response(null, { status: 204 })
    }
    if (url.pathname.endsWith('/finalize')) {
      const uploadId = url.pathname.split('/').at(-2)
      const index = Number(uploadId.split('_').at(-1))
      const attempt = (finalizationAttempts.get(uploadId) ?? 0) + 1
      finalizationAttempts.set(uploadId, attempt)
      if (index < 3 && attempt === 1) {
        return Response.json({ code: 'skill_finalize_busy' }, { status: 503 })
      }
      return Response.json(
        {
          version: {
            versionId: `version_${index}`,
            archiveSha256: String(index).padStart(64, '0')
          }
        },
        { status: 201 }
      )
    }
    if (init.method === 'DELETE') {
      deleted.push(url.pathname)
      return new Response(null, { status: 204 })
    }
    throw new Error(`unexpected request ${init.method ?? 'GET'} ${url}`)
  }

  await runSkillFinalizationLoad(
    [
      '--api-origin',
      'https://cloud-api-staging.onorca.dev',
      '--auth-origin',
      'https://auth-staging.onorca.dev'
    ],
    {
      emit: (event) => events.push(event),
      fetch: fetchImpl,
      fixtureFactory: ({ packageId, versionId }) => {
        const index = Number(packageId.split('_').at(-1))
        return {
          archive: Buffer.alloc(index + 1),
          archiveSha256: String(index).padStart(64, '0'),
          manifest: { packageId, versionId: `version_${index}` }
        }
      },
      randomUUID: () => '12345678-1234-1234-1234-123456789abc',
      requestTokens: async () => ({
        owner: { accessToken: 'owner' },
        recipient: { accessToken: 'recipient' },
        outsider: { accessToken: 'outsider' }
      }),
      wait: async () => undefined
    }
  )

  assert.equal(events.length, 1)
  assert.deepEqual(
    {
      requests: events[0].requests,
      skillsPerBundle: events[0].skillsPerBundle,
      succeeded: events[0].succeeded,
      saturated: events[0].saturated
    },
    { requests: 12, skillsPerBundle: 30, succeeded: 9, saturated: 3 }
  )
  assert.equal(deleted.length, 12)
  assert.equal(
    [...finalizationAttempts.values()].filter((count) => count === 2).length,
    3
  )
})

test('publishes and deletes completed preparations when a later upload fails', async () => {
  const finalized = []
  const deleted = []
  let uploadCount = 0
  const fetchImpl = async (value, init = {}) => {
    const url = new URL(value)
    if (url.pathname === '/v1/skill-packages/uploads') {
      const index = uploadCount
      uploadCount += 1
      return Response.json(
        {
          upload: {
            id: `upload_${index}`,
            policy: {
              url: `https://storage.googleapis.com/upload_${index}`,
              fields: { key: `upload_${index}` }
            }
          }
        },
        { status: 201 }
      )
    }
    if (url.hostname === 'storage.googleapis.com') {
      const index = Number(url.pathname.split('_').at(-1))
      return new Response(null, { status: index === 2 ? 500 : 204 })
    }
    if (url.pathname.endsWith('/finalize')) {
      const index = Number(url.pathname.split('/').at(-2).split('_').at(-1))
      finalized.push(index)
      return Response.json(
        {
          version: {
            versionId: `version_${index}`,
            archiveSha256: String(index).padStart(64, '0')
          }
        },
        { status: 201 }
      )
    }
    if (init.method === 'DELETE') {
      deleted.push(Number(url.pathname.split('_').at(-1)))
      return new Response(null, { status: 204 })
    }
    throw new Error(`unexpected request ${init.method ?? 'GET'} ${url}`)
  }

  await assert.rejects(
    runSkillFinalizationLoad(
      [
        '--api-origin',
        'https://cloud-api-staging.onorca.dev',
        '--auth-origin',
        'https://auth-staging.onorca.dev'
      ],
      {
        fetch: fetchImpl,
        fixtureFactory: ({ packageId }) => {
          const index = Number(packageId.split('_').at(-1))
          return {
            archive: Buffer.alloc(index + 1),
            archiveSha256: String(index).padStart(64, '0'),
            manifest: { packageId, versionId: `version_${index}` }
          }
        },
        randomUUID: () => '12345678-1234-1234-1234-123456789abc',
        requestTokens: async () => ({
          owner: { accessToken: 'owner' },
          recipient: { accessToken: 'recipient' },
          outsider: { accessToken: 'outsider' }
        }),
        wait: async () => undefined
      }
    ),
    /direct skill upload failed with 500/
  )

  assert.equal(uploadCount, 3)
  assert.deepEqual(finalized, [0, 1])
  assert.deepEqual(deleted, [0, 1])
})

test('bounds saturation at six finalization attempts per package', async () => {
  let finalizationAttempts = 0
  const fetchImpl = async (value, init = {}) => {
    const url = new URL(value)
    if (url.pathname === '/v1/skill-packages/uploads') {
      const index = Number(JSON.parse(init.body).expectedCompressedBytes) - 1
      return Response.json(
        {
          upload: {
            id: `upload_${index}`,
            policy: {
              url: `https://storage.googleapis.com/upload_${index}`,
              fields: { key: `upload_${index}` }
            }
          }
        },
        { status: 201 }
      )
    }
    if (url.hostname === 'storage.googleapis.com') {
      return new Response(null, { status: 204 })
    }
    if (url.pathname.endsWith('/finalize')) {
      finalizationAttempts += 1
      return Response.json({ code: 'skill_finalize_busy' }, { status: 503 })
    }
    if (init.method === 'DELETE') {
      return Response.json(
        { code: 'skill_package_not_found' },
        { status: 404 }
      )
    }
    throw new Error(`unexpected request ${init.method ?? 'GET'} ${url}`)
  }

  await assert.rejects(
    runSkillFinalizationLoad(
      [
        '--api-origin',
        'https://cloud-api-staging.onorca.dev',
        '--auth-origin',
        'https://auth-staging.onorca.dev'
      ],
      {
        fetch: fetchImpl,
        fixtureFactory: ({ packageId, versionId }) => ({
          archive: Buffer.alloc(Number(packageId.split('_').at(-1)) + 1),
          archiveSha256: '0'.repeat(64),
          manifest: { packageId, versionId }
        }),
        randomUUID: () => '12345678-1234-1234-1234-123456789abc',
        requestTokens: async () => ({
          owner: { accessToken: 'owner' },
          recipient: { accessToken: 'recipient' },
          outsider: { accessToken: 'outsider' }
        }),
        wait: async () => undefined
      }
    ),
    (error) =>
      error instanceof AggregateError &&
      error.errors.length === 12 &&
      error.errors.every(
        (failure) =>
          failure instanceof Error &&
          failure.message === 'finalization load retry budget exhausted'
      )
  )

  assert.equal(finalizationAttempts, 12 * 6)
})

test('waits for every retry before cleanup when one retry fails', async () => {
  const attempts = new Map()
  const completedRetries = new Set()
  let cleanedBeforeRetriesSettled = false
  const fetchImpl = async (value, init = {}) => {
    const url = new URL(value)
    if (url.pathname === '/v1/skill-packages/uploads') {
      const index = Number(JSON.parse(init.body).expectedCompressedBytes) - 1
      return Response.json(
        {
          upload: {
            id: `upload_${index}`,
            policy: {
              url: `https://storage.googleapis.com/upload_${index}`,
              fields: { key: `upload_${index}` }
            }
          }
        },
        { status: 201 }
      )
    }
    if (url.hostname === 'storage.googleapis.com') {
      return new Response(null, { status: 204 })
    }
    if (url.pathname.endsWith('/finalize')) {
      const index = Number(url.pathname.split('/').at(-2).split('_').at(-1))
      const attempt = (attempts.get(index) ?? 0) + 1
      attempts.set(index, attempt)
      if (attempt === 1) {
        return Response.json({ code: 'skill_finalize_busy' }, { status: 503 })
      }
      if (index === 0) return Response.json({}, { status: 429 })
      completedRetries.add(index)
      return Response.json(
        {
          version: {
            versionId: `version_${index}`,
            archiveSha256: String(index).padStart(64, '0')
          }
        },
        { status: 201 }
      )
    }
    if (init.method === 'DELETE') {
      if (completedRetries.size !== 11) cleanedBeforeRetriesSettled = true
      return new Response(null, { status: 204 })
    }
    throw new Error(`unexpected request ${init.method ?? 'GET'} ${url}`)
  }

  await assert.rejects(
    runSkillFinalizationLoad(
      [
        '--api-origin',
        'https://cloud-api-staging.onorca.dev',
        '--auth-origin',
        'https://auth-staging.onorca.dev'
      ],
      standardOverrides(fetchImpl)
    ),
    /unexpected finalization load response 429/
  )
  assert.equal(cleanedBeforeRetriesSettled, false)
})

test('deletes one exact failed load package set', async () => {
  const deleted = []
  const events = []
  await runSkillFinalizationLoad(
    [
      '--api-origin',
      'https://cloud-api-staging.onorca.dev',
      '--auth-origin',
      'https://auth-staging.onorca.dev',
      '--cleanup-suffix',
      '0123456789ab'
    ],
    {
      ...standardOverrides(async (value, init = {}) => {
        const url = new URL(value)
        assert.equal(init.method, 'DELETE')
        deleted.push(url.pathname)
        return new Response(null, { status: deleted.length <= 4 ? 204 : 404 })
      }),
      emit: (event) => events.push(event)
    }
  )
  assert.equal(deleted.length, 12)
  assert.deepEqual(events, [
    {
      event: 'skill_finalization_load_cleanup_complete',
      requests: 12,
      deleted: 4,
      unavailable: 8
    }
  ])
})

function standardOverrides(fetchImpl) {
  return {
    fetch: fetchImpl,
    fixtureFactory: ({ packageId }) => {
      const index = Number(packageId.split('_').at(-1))
      return {
        archive: Buffer.alloc(index + 1),
        archiveSha256: String(index).padStart(64, '0'),
        manifest: { packageId, versionId: `version_${index}` }
      }
    },
    randomUUID: () => '12345678-1234-1234-1234-123456789abc',
    requestTokens: async () => ({
      owner: { accessToken: 'owner' },
      recipient: { accessToken: 'recipient' },
      outsider: { accessToken: 'outsider' }
    }),
    wait: async () => undefined
  }
}

test('serializes the reviewed staging load with API deployment', async () => {
  const workflow = await readFile(
    new URL(
      '../../../.github/workflows/cloud-load-skill-finalization-staging.yml',
      import.meta.url
    ),
    'utf8'
  )
  assert.match(workflow, /group: deploy-artifacts-staging/)
  assert.match(workflow, /environment: staging/)
  assert.match(workflow, /\.requests == 12 and \.skillsPerBundle == 30/)
  assert.match(workflow, /databaseConnectionsMax < 80/)
})
