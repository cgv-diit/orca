import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { gunzipSync } from 'node:zlib'
import {
  smokeSkillLifecycle,
  workflowSkillBundleFixture
} from './smoke-skill-deployment.mjs'

test('builds a bounded 30-skill load fixture', () => {
  const fixture = workflowSkillBundleFixture({
    packageId: 'load_package',
    versionId: 'load_version',
    name: 'load-bundle',
    revision: 1,
    skillCount: 30,
    bodyBytesPerSkill: 1024
  })
  const manifest = archiveManifest(fixture.archive)
  assert.equal(manifest.skills.length, 30)
  assert.equal(manifest.skills[0].name, 'load-bundle-1')
  assert.equal(manifest.skills[1].name, 'load-bundle-10')
  assert.equal(manifest.skills.at(-1).name, 'load-bundle-9')
  assert.deepEqual(
    manifest.skills.map((skill) => skill.name),
    manifest.skills.map((skill) => skill.name).toSorted()
  )
  assert.ok(fixture.extractedBytes > 30 * 1024)
})

test('exercises owner publication and anonymous bearer-link lifecycle', async () => {
  const state = {
    deleted: false,
    shares: new Map(),
    uploads: new Map(),
    versions: []
  }
  let uploadCounter = 0
  let shareCounter = 0
  const fetchImpl = async (urlValue, init = {}) => {
    const url = new URL(urlValue)
    const method = init.method ?? 'GET'
    const authorization = new Headers(init.headers).get('authorization')
    if (url.hostname === 'storage.googleapis.com') {
      if (method === 'POST') {
        const archive = Buffer.from(await init.body.get('file').arrayBuffer())
        state.uploads.set(init.body.get('key'), { archive })
        return new Response(null, { status: 204 })
      }
      const versionId = url.pathname.split('/').at(-1)
      const version = state.versions.find(
        (entry) => entry.manifest.versionId === versionId
      )
      return state.deleted || !version
        ? new Response(null, { status: 404 })
        : new Response(version.archive, { status: 200 })
    }
    if (url.pathname === '/v1/skill-packages/uploads' && method === 'POST') {
      if (!authorization)
        return Response.json({ code: 'invalid_access_token' }, { status: 401 })
      const body = JSON.parse(init.body)
      if (body.expectedCompressedBytes > 40 * 1024 * 1024) {
        return Response.json(
          { code: 'skill_upload_request_invalid' },
          { status: 400 }
        )
      }
      const id = `upload_${++uploadCounter}`
      return Response.json(
        {
          upload: {
            id,
            policy: {
              url: 'https://storage.googleapis.com/upload',
              fields: { key: id }
            }
          }
        },
        { status: 201 }
      )
    }
    if (url.pathname.endsWith('/finalize') && method === 'POST') {
      const uploadId = url.pathname.split('/').at(-2)
      const current = state.uploads.get(uploadId)
      if (current.finalized) {
        return Response.json({ version: current.finalized }, { status: 201 })
      }
      let manifest
      try {
        manifest = archiveManifest(current.archive)
      } catch {
        return Response.json(
          { code: 'skill_package_tar_truncated' },
          { status: 400 }
        )
      }
      current.manifest = manifest
      state.versions.push(current)
      current.finalized = {
        ...manifest,
        archiveSha256: sha256(current.archive)
      }
      return Response.json({ version: current.finalized }, { status: 201 })
    }
    if (url.pathname.endsWith('/shares') && method === 'POST') {
      const body = JSON.parse(init.body)
      const id = `share_${++shareCounter}`
      state.shares.set(id, { ...body, revoked: false })
      return Response.json(
        { share: { id, url: `https://share.example.test/skills/share/${id}` } },
        { status: 201 }
      )
    }
    if (url.pathname === '/v1/skill-shares' && method === 'GET') {
      const shares = [...state.shares.entries()]
        .filter(
          ([, share]) =>
            !share.revoked &&
            (!share.expiresAt || Date.parse(share.expiresAt) > Date.now())
        )
        .map(([id]) => ({
          id,
          url: `https://share.example.test/skills/share/${id}`
        }))
      return Response.json(
        { shares },
        { headers: { 'cache-control': 'no-store' } }
      )
    }
    if (url.pathname.startsWith('/v1/skill-shares/')) {
      const [, , , shareId, action] = url.pathname.split('/')
      const share = state.shares.get(shareId)
      if (
        !share ||
        share.revoked ||
        (share.expiresAt && Date.parse(share.expiresAt) <= Date.now())
      ) {
        return Response.json(
          { code: 'skill_share_not_found' },
          { status: 404, headers: { 'cache-control': 'no-store' } }
        )
      }
      if (method === 'DELETE') {
        assert.equal(authorization, 'Bearer owner')
        share.revoked = true
        return new Response(null, { status: 204 })
      }
      const requested =
        action === 'download-grants'
          ? JSON.parse(init.body).versionId
          : undefined
      const versionId =
        requested ??
        share.pinnedVersionId ??
        state.versions.at(-1).manifest.versionId
      const version = state.versions.find(
        (entry) => entry.manifest.versionId === versionId
      )
      const publicVersion = {
        ...version.manifest,
        archiveSha256: sha256(version.archive)
      }
      if (action === 'download-grants') {
        return Response.json(
          {
            grant: {
              url: `https://storage.googleapis.com/download/${versionId}`
            },
            version: publicVersion
          },
          { headers: { 'cache-control': 'no-store' } }
        )
      }
      return Response.json(
        { share: { id: shareId, version: publicVersion } },
        { headers: { 'cache-control': 'no-store' } }
      )
    }
    if (url.pathname.startsWith('/v1/skill-packages/')) {
      if (state.deleted) {
        return Response.json(
          { code: 'skill_package_not_found' },
          { status: 404 }
        )
      }
      if (method === 'DELETE') {
        state.deleted = true
        return new Response(null, { status: 204 })
      }
      return Response.json({
        package: {
          versions: state.versions.map((entry) => ({
            ...entry.manifest,
            archiveSha256: sha256(entry.archive)
          }))
        }
      })
    }
    throw new Error(`unexpected request ${method} ${url.pathname}`)
  }

  await smokeSkillLifecycle(
    'https://api.example.test',
    fetchImpl,
    {
      ownerToken: 'owner'
    },
    'test',
    40 * 1024 * 1024
  )
  assert.equal(state.deleted, true)
  assert.equal(state.versions.length, 2)
  assert.ok([...state.shares.values()].some((share) => share.revoked))
})

function archiveManifest(archive) {
  const tar = gunzipSync(archive)
  let offset = 0
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512)
    if (header.every((byte) => byte === 0)) break
    const path = header.subarray(0, 100).toString('utf8').replaceAll('\0', '')
    const size = Number.parseInt(
      header.subarray(124, 136).toString('ascii').replaceAll('\0', '').trim(),
      8
    )
    if (path === 'dev.orca.skill-sharing/manifest.json') {
      return JSON.parse(
        tar.subarray(offset + 512, offset + 512 + size).toString('utf8')
      )
    }
    offset += 512 + Math.ceil(size / 512) * 512
  }
  throw new Error('bundle manifest missing')
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}
