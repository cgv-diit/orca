import { createHash, randomUUID } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { deploymentOrigin } from './smoke-artifact-deployment.mjs'

const REQUEST_TIMEOUT_MS = 30_000
const CONTENT_TYPE = 'application/vnd.orca.skill+tar+gzip'

export async function smokeSkillLifecycle(
  origin,
  fetchImpl,
  credentials,
  label,
  maximumCompressedBytes
) {
  const apiOrigin = deploymentOrigin(origin)
  await expectStatus(
    fetchImpl,
    `${label} anonymous skill upload`,
    `${apiOrigin}/v1/skill-packages/uploads`,
    401,
    { method: 'POST' }
  )
  const suffix = randomUUID().replaceAll('-', '').slice(0, 16)
  const packageId = `smokepkg_${suffix}`
  const name = `workflow-smoke-${suffix}`
  const first = workflowSkillBundleFixture({
    packageId,
    versionId: `smokev1_${suffix}`,
    name,
    revision: 1
  })
  const second = workflowSkillBundleFixture({
    packageId,
    versionId: `smokev2_${suffix}`,
    name,
    revision: 2
  })
  let packageCreated = false
  let smokeError
  try {
    await rejectOversizedUpload(
      apiOrigin,
      fetchImpl,
      credentials.ownerToken,
      suffix,
      maximumCompressedBytes
    )
    await rejectCorruptUpload(
      apiOrigin,
      fetchImpl,
      credentials.ownerToken,
      suffix
    )
    await publishSkillFixture(
      apiOrigin,
      fetchImpl,
      credentials.ownerToken,
      first,
      `upload1_${suffix}`
    )
    packageCreated = true
    const pinnedShare = await createShare(
      apiOrigin,
      fetchImpl,
      credentials.ownerToken,
      packageId,
      `share1_${suffix}`,
      { pinnedVersionId: first.manifest.versionId }
    )
    const pinned = await previewShare(
      fetchImpl,
      `${label} anonymous pinned share`,
      `${apiOrigin}/v1/skill-shares/${pinnedShare.id}`
    )
    assertEqual(
      pinned.share?.version?.versionId,
      first.manifest.versionId,
      'pinned version'
    )
    await previewShare(
      fetchImpl,
      `${label} invalid authorization ignored for preview`,
      `${apiOrigin}/v1/skill-shares/${pinnedShare.id}`,
      authHeaders('invalid-smoke-token')
    )
    await verifyGrant(
      apiOrigin,
      fetchImpl,
      pinnedShare.id,
      first,
      'remote',
      undefined,
      authHeaders('invalid-smoke-token')
    )
    const pinnedInventory = await listOwnedShares(
      apiOrigin,
      fetchImpl,
      credentials.ownerToken,
      `${label} owner share inventory`
    )
    assertInventoryContains(pinnedInventory, pinnedShare)

    await publishSkillFixture(
      apiOrigin,
      fetchImpl,
      credentials.ownerToken,
      second,
      `upload2_${suffix}`
    )
    const details = await expectJson(
      fetchImpl,
      `${label} version catalog`,
      `${apiOrigin}/v1/skill-packages/${packageId}`,
      200,
      { headers: authHeaders(credentials.ownerToken) }
    )
    assertEqual(details.package?.versions?.length, 2, 'version catalog length')
    const latestShare = await createShare(
      apiOrigin,
      fetchImpl,
      credentials.ownerToken,
      packageId,
      `share2_${suffix}`,
      {}
    )
    const latest = await verifyGrant(
      apiOrigin,
      fetchImpl,
      latestShare.id,
      second,
      'local'
    )
    await verifyGrant(
      apiOrigin,
      fetchImpl,
      latestShare.id,
      first,
      'local',
      first.manifest.versionId
    )

    const expiringShare = await createShare(
      apiOrigin,
      fetchImpl,
      credentials.ownerToken,
      packageId,
      `share3_${suffix}`,
      { expiresAt: new Date(Date.now() + 1_000).toISOString() }
    )
    await new Promise((resolve) => setTimeout(resolve, 1_500))
    const missingShareId = `missing_${suffix}`
    const missingShape = await unavailableShareShape(
      apiOrigin,
      fetchImpl,
      missingShareId,
      `${label} missing share`
    )
    const expiredShape = await unavailableShareShape(
      apiOrigin,
      fetchImpl,
      expiringShare.id,
      `${label} expired share`
    )
    assertEqual(
      JSON.stringify(expiredShape),
      JSON.stringify(missingShape),
      'expired share shape'
    )
    await expectStatus(
      fetchImpl,
      `${label} revoke share`,
      `${apiOrigin}/v1/skill-shares/${latestShare.id}`,
      204,
      { method: 'DELETE', headers: authHeaders(credentials.ownerToken) }
    )
    const inventoryAfterRevoke = await listOwnedShares(
      apiOrigin,
      fetchImpl,
      credentials.ownerToken,
      `${label} owner inventory after revoke`
    )
    assertInventoryOmits(inventoryAfterRevoke, latestShare.id)
    const revokedShape = await unavailableShareShape(
      apiOrigin,
      fetchImpl,
      latestShare.id,
      `${label} revoked share`
    )
    assertEqual(
      JSON.stringify(revokedShape),
      JSON.stringify(missingShape),
      'revoked share shape'
    )
    await expectStatus(
      fetchImpl,
      `${label} delete package`,
      `${apiOrigin}/v1/skill-packages/${packageId}`,
      204,
      { method: 'DELETE', headers: authHeaders(credentials.ownerToken) }
    )
    packageCreated = false
    await expectStatus(
      fetchImpl,
      `${label} deleted package`,
      `${apiOrigin}/v1/skill-packages/${packageId}`,
      404,
      { headers: authHeaders(credentials.ownerToken) }
    )
    const deletedObject = await request(fetchImpl, latest.downloadUrl)
    if (deletedObject.status !== 404) {
      throw new Error(
        `${label} deleted package object expected 404, got ${deletedObject.status}`
      )
    }
    await deletedObject.body?.cancel()
  } catch (error) {
    smokeError = error
  } finally {
    if (packageCreated) {
      try {
        await expectStatus(
          fetchImpl,
          `${label} package cleanup`,
          `${apiOrigin}/v1/skill-packages/${packageId}`,
          204,
          { method: 'DELETE', headers: authHeaders(credentials.ownerToken) }
        )
      } catch (cleanupError) {
        smokeError = smokeError
          ? new AggregateError(
              [smokeError, cleanupError],
              `${label} skill smoke and cleanup failed`
            )
          : cleanupError
      }
    }
  }
  if (smokeError) throw smokeError
}

export async function publishSkillFixture(
  origin,
  fetchImpl,
  token,
  fixture,
  idempotencyKey
) {
  const uploadId = await beginSkillUpload(
    origin,
    fetchImpl,
    token,
    fixture,
    idempotencyKey
  )
  await uploadSkillArchive(fetchImpl, fixture, uploadId.policy)
  const finalized = await finalizeSkillUpload(
    origin,
    fetchImpl,
    token,
    uploadId.id,
    fixture.revision
  )
  assertPublishedVersion(finalized, fixture)
  const retried = await finalizeSkillUpload(
    origin,
    fetchImpl,
    token,
    uploadId.id,
    fixture.revision
  )
  assertPublishedVersion(retried, fixture)
}

async function rejectOversizedUpload(
  origin,
  fetchImpl,
  token,
  suffix,
  maximumCompressedBytes
) {
  await expectCode(
    fetchImpl,
    'reject oversized skill upload',
    `${origin}/v1/skill-packages/uploads`,
    400,
    'skill_upload_request_invalid',
    {
      method: 'POST',
      headers: authHeaders(token, {
        'content-type': 'application/json',
        'idempotency-key': `oversized_${suffix}`
      }),
      body: JSON.stringify({
        expectedArchiveSha256: '0'.repeat(64),
        expectedCompressedBytes: maximumCompressedBytes + 1
      })
    }
  )
}

async function rejectCorruptUpload(origin, fetchImpl, token, suffix) {
  const archive = gzipSync(Buffer.from('not a tar archive'))
  const fixture = { archive, archiveSha256: sha256(archive) }
  const upload = await beginSkillUpload(
    origin,
    fetchImpl,
    token,
    fixture,
    `corrupt_${suffix}`
  )
  await uploadSkillArchive(fetchImpl, fixture, upload.policy)
  await expectCode(
    fetchImpl,
    'reject corrupt skill package',
    `${origin}/v1/skill-packages/uploads/${upload.id}/finalize`,
    400,
    'skill_package_tar_truncated',
    {
      method: 'POST',
      headers: authHeaders(token, { 'content-type': 'application/json' }),
      body: JSON.stringify({ releaseNotes: 'Workflow corrupt-package smoke' })
    }
  )
}

export async function beginSkillUpload(
  origin,
  fetchImpl,
  token,
  fixture,
  idempotencyKey
) {
  const created = await expectJson(
    fetchImpl,
    'create skill upload',
    `${origin}/v1/skill-packages/uploads`,
    201,
    {
      method: 'POST',
      headers: authHeaders(token, {
        'content-type': 'application/json',
        'idempotency-key': idempotencyKey
      }),
      body: JSON.stringify({
        expectedArchiveSha256: fixture.archiveSha256,
        expectedCompressedBytes: fixture.archive.length
      })
    }
  )
  return {
    id: requireId(created.upload?.id, 'upload id'),
    policy: created.upload?.policy
  }
}

export async function uploadSkillArchive(fetchImpl, fixture, policy) {
  const policyUrl = storageUrl(policy?.url, 'upload policy')
  if (!policy?.fields || typeof policy.fields !== 'object') {
    throw new Error('upload policy fields are missing')
  }
  const form = new FormData()
  for (const [name, value] of Object.entries(policy.fields)) {
    if (typeof value !== 'string')
      throw new Error('upload policy field is invalid')
    form.append(name, value)
  }
  form.append(
    'file',
    new Blob([fixture.archive], { type: CONTENT_TYPE }),
    'package.tar.gz'
  )
  const uploaded = await request(fetchImpl, policyUrl, {
    method: 'POST',
    body: form
  })
  if (![200, 201, 204].includes(uploaded.status)) {
    throw new Error(`direct skill upload failed with ${uploaded.status}`)
  }
  await uploaded.body?.cancel()
}

export function finalizeSkillUpload(
  origin,
  fetchImpl,
  token,
  uploadId,
  revision
) {
  return expectJson(
    fetchImpl,
    'finalize skill upload',
    `${origin}/v1/skill-packages/uploads/${uploadId}/finalize`,
    201,
    {
      method: 'POST',
      headers: authHeaders(token, { 'content-type': 'application/json' }),
      body: JSON.stringify({
        releaseNotes: `Workflow smoke revision ${revision}`
      })
    }
  )
}

function assertPublishedVersion(finalized, fixture) {
  assertEqual(
    finalized.version?.versionId,
    fixture.manifest.versionId,
    'finalized version'
  )
  assertEqual(
    finalized.version?.archiveSha256,
    fixture.archiveSha256,
    'finalized archive'
  )
}

export async function createShare(
  origin,
  fetchImpl,
  token,
  packageId,
  idempotencyKey,
  body
) {
  const created = await expectJson(
    fetchImpl,
    'create skill share',
    `${origin}/v1/skill-packages/${packageId}/shares`,
    201,
    {
      method: 'POST',
      headers: authHeaders(token, {
        'content-type': 'application/json',
        'idempotency-key': idempotencyKey
      }),
      body: JSON.stringify(body)
    }
  )
  const id = requireId(created.share?.id, 'share id')
  const url = new URL(created.share?.url)
  if (
    url.protocol !== 'https:' ||
    !url.pathname.endsWith(`/skills/share/${id}`)
  ) {
    throw new Error('share URL is invalid')
  }
  return { id, url: url.toString() }
}

export async function verifyGrant(
  origin,
  fetchImpl,
  shareId,
  fixture,
  installTarget,
  versionId,
  headers = {}
) {
  const response = await request(
    fetchImpl,
    `${origin}/v1/skill-shares/${shareId}/download-grants`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({
        installTarget,
        ...(versionId ? { versionId } : {})
      })
    }
  )
  const granted = await expectedJson(
    response,
    'create skill download grant',
    200
  )
  assertNoStore(response, 'create skill download grant')
  assertEqual(
    granted.version?.versionId,
    fixture.manifest.versionId,
    'granted version'
  )
  assertEqual(
    granted.version?.archiveSha256,
    fixture.archiveSha256,
    'granted archive'
  )
  const downloadUrl = storageUrl(granted.grant?.url, 'download grant')
  const download = await request(fetchImpl, downloadUrl)
  if (!download.ok)
    throw new Error(`skill package download failed with ${download.status}`)
  const bytes = Buffer.from(await download.arrayBuffer())
  assertEqual(sha256(bytes), fixture.archiveSha256, 'downloaded archive')
  return { downloadUrl }
}

async function previewShare(fetchImpl, label, url, headers = {}) {
  const response = await request(fetchImpl, url, { headers })
  const body = await expectedJson(response, label, 200)
  assertNoStore(response, label)
  return body
}

async function listOwnedShares(origin, fetchImpl, token, label) {
  const response = await request(fetchImpl, `${origin}/v1/skill-shares`, {
    headers: authHeaders(token)
  })
  const body = await expectedJson(response, label, 200)
  assertNoStore(response, label)
  if (!Array.isArray(body.shares))
    throw new Error(`${label} did not return shares`)
  return body.shares
}

function assertInventoryContains(inventory, expected) {
  const share = inventory.find((candidate) => candidate.id === expected.id)
  if (!share) throw new Error('owner inventory omitted active share')
  assertEqual(share.url, expected.url, 'owner inventory share URL')
}

function assertInventoryOmits(inventory, shareId) {
  if (inventory.some((share) => share.id === shareId)) {
    throw new Error('owner inventory retained revoked share')
  }
}

async function unavailableShareShape(origin, fetchImpl, shareId, label) {
  const preview = await request(
    fetchImpl,
    `${origin}/v1/skill-shares/${shareId}`
  )
  const previewBody = await expectedJson(preview, `${label} preview`, 404)
  assertNoStore(preview, `${label} preview`)
  const grant = await request(
    fetchImpl,
    `${origin}/v1/skill-shares/${shareId}/download-grants`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ installTarget: 'local' })
    }
  )
  const grantBody = await expectedJson(grant, `${label} grant`, 404)
  assertNoStore(grant, `${label} grant`)
  return { preview: previewBody, grant: grantBody }
}

export function workflowSkillBundleFixture({
  packageId,
  versionId,
  name,
  revision,
  skillCount = 1,
  bodyBytesPerSkill = 0
}) {
  if (!Number.isInteger(skillCount) || skillCount < 1 || skillCount > 30) {
    throw new Error('workflow skill count is invalid')
  }
  if (
    !Number.isInteger(bodyBytesPerSkill) ||
    bodyBytesPerSkill < 0 ||
    bodyBytesPerSkill > 512 * 1024
  ) {
    throw new Error('workflow skill body size is invalid')
  }
  const skills = Array.from({ length: skillCount }, (_, index) => {
    const skillName = skillCount === 1 ? name : `${name}-${index + 1}`
    const prefix = `---\nname: ${skillName}\ndescription: Workflow smoke\n---\n\n# Revision ${revision}\n`
    const lineCount = Math.ceil(bodyBytesPerSkill / 65)
    const body = Array.from({ length: lineCount }, (_value, line) =>
      sha256(Buffer.from(`${skillName}:${revision}:${line}`))
    ).join('\n')
    const bytes = Buffer.from(`${prefix}${body}\n`)
    const file = {
      path: 'SKILL.md',
      size: bytes.length,
      executable: false,
      classification: 'text',
      sha256: sha256(bytes),
      identitySha256: sha256(bytes)
    }
    const digest = sha256(
      Buffer.from(
        JSON.stringify([
          {
            path: file.path,
            executable: file.executable,
            classification: file.classification,
            identitySha256: file.identitySha256
          }
        ])
      )
    )
    return {
      entry: {
        id: skillName,
        name: skillName,
        description: 'Workflow smoke',
        digest,
        files: [file]
      },
      bytes
    }
  }).sort((left, right) =>
    left.entry.name < right.entry.name
      ? -1
      : left.entry.name > right.entry.name
        ? 1
        : 0
  )
  const manifest = {
    schemaVersion: 1,
    packageId,
    versionId,
    bundleName: name,
    description: 'Workflow smoke',
    createdAt: new Date().toISOString(),
    skills: skills.map((skill) => skill.entry),
    bundleDigest: sha256(
      Buffer.from(
        JSON.stringify(
          skills.map(({ entry }) => ({
            id: entry.id,
            name: entry.name,
            digest: entry.digest
          }))
        )
      )
    )
  }
  const plugin = {
    $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
    name,
    version: versionId,
    description: 'Workflow smoke'
  }
  const pluginBytes = Buffer.from(JSON.stringify(plugin))
  const manifestBytes = Buffer.from(JSON.stringify(manifest))
  const tar = Buffer.concat([
    tarEntry('plugin.json', pluginBytes),
    tarEntry('dev.orca.skill-sharing/manifest.json', manifestBytes),
    ...skills.map((skill) =>
      tarEntry(`skills/${skill.entry.name}/SKILL.md`, skill.bytes)
    ),
    Buffer.alloc(1024)
  ])
  const archive = gzipSync(tar)
  return {
    archive,
    archiveSha256: sha256(archive),
    extractedBytes:
      pluginBytes.length +
      manifestBytes.length +
      skills.reduce((total, skill) => total + skill.bytes.length, 0),
    manifest,
    revision
  }
}

function tarEntry(path, bytes) {
  const header = Buffer.alloc(512)
  header.write(path, 0, 100, 'utf8')
  header.write('0000644\0', 100, 8)
  header.write('0000000\0', 108, 8)
  header.write('0000000\0', 116, 8)
  header.write(`${bytes.length.toString(8).padStart(11, '0')}\0`, 124, 12)
  header.write('00000000000\0', 136, 12)
  header.fill(0x20, 148, 156)
  header[156] = '0'.charCodeAt(0)
  header.write('ustar', 257, 5)
  header.write('00', 263, 2)
  const checksum = header.reduce((sum, byte) => sum + byte, 0)
  header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii')
  const padding = (512 - (bytes.length % 512)) % 512
  return Buffer.concat([header, bytes, Buffer.alloc(padding)])
}

function storageUrl(value, label) {
  const url = new URL(value)
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    (url.hostname !== 'storage.googleapis.com' &&
      !url.hostname.endsWith('.storage.googleapis.com'))
  ) {
    throw new Error(`${label} has an invalid storage origin`)
  }
  return url.toString()
}

function request(fetchImpl, url, init = {}) {
  return fetchImpl(url, {
    ...init,
    redirect: 'error',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  })
}

async function expectJson(fetchImpl, label, url, status, init) {
  const response = await request(fetchImpl, url, init)
  return expectedJson(response, label, status)
}

async function expectedJson(response, label, status) {
  if (response.status !== status)
    throw new Error(`${label} expected ${status}, got ${response.status}`)
  try {
    return await response.json()
  } catch {
    throw new Error(`${label} did not return JSON`)
  }
}

function assertNoStore(response, label) {
  if (response.headers.get('cache-control') !== 'no-store') {
    throw new Error(`${label} did not disable caching`)
  }
}

async function expectStatus(fetchImpl, label, url, status, init) {
  const response = await request(fetchImpl, url, init)
  if (response.status !== status)
    throw new Error(`${label} expected ${status}, got ${response.status}`)
  await response.body?.cancel()
}

async function expectCode(fetchImpl, label, url, status, code, init) {
  const response = await request(fetchImpl, url, init)
  if (response.status !== status) {
    throw new Error(`${label} expected ${status}, got ${response.status}`)
  }
  let body
  try {
    body = await response.json()
  } catch {
    throw new Error(`${label} did not return JSON`)
  }
  assertEqual(body?.code, code, `${label} code`)
}

function authHeaders(token, headers = {}) {
  return { ...headers, authorization: `Bearer ${token}` }
}

function requireId(value, label) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) {
    throw new Error(`${label} is missing`)
  }
  return value
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

function assertEqual(actual, expected, label) {
  if (actual !== expected)
    throw new Error(`${label} expected ${expected}, got ${actual}`)
}
