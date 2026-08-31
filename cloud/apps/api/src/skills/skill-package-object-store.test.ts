import { createHash } from 'node:crypto'
import type { Storage } from '@google-cloud/storage'
import { describe, expect, it, vi } from 'vitest'
import {
  GcsSkillPackageObjectStore,
  SKILL_PACKAGE_CONTENT_TYPE,
  type SkillUploadObject
} from './skill-package-object-store.js'

const archiveSha256 = 'a'.repeat(64)
const packageDigest = 'b'.repeat(64)
const ownerTenantId = 'org:tenant-1'
const tenantHash = createHash('sha256').update(ownerTenantId).digest('hex')
const publishedObjectKey = `packages/v1/tenants/${tenantHash}/sha256/aa/${archiveSha256}/package.tar.gz`
const upload: SkillUploadObject = {
  objectKey: 'uploads/upload_1/package.tar.gz',
  generation: '3',
  compressedBytes: 100,
  contentType: SKILL_PACKAGE_CONTENT_TYPE,
  uploadId: 'upload_1',
  archiveSha256
}

function existingObjectFixture(metadata: Record<string, unknown>) {
  const source = { copy: vi.fn(async () => Promise.reject({ code: 412 })) }
  const destination = {
    getMetadata: vi.fn(async () => [
      {
        name: publishedObjectKey,
        size: upload.compressedBytes,
        contentType: SKILL_PACKAGE_CONTENT_TYPE,
        ...metadata
      }
    ])
  }
  const bucket = {
    file: vi.fn((objectKey: string) =>
      objectKey === upload.objectKey ? source : destination
    )
  }
  const storage = { bucket: vi.fn(() => bucket) }
  return {
    store: new GcsSkillPackageObjectStore(
      'private-skill-packages',
      storage as unknown as Storage
    ),
    destination
  }
}

describe('GcsSkillPackageObjectStore immutable publication', () => {
  it('binds new final-object metadata to the validated archive identity', async () => {
    const published = { getMetadata: vi.fn(async () => [{ generation: '8' }]) }
    const source = { copy: vi.fn(async () => [published]) }
    const bucket = {
      file: vi.fn((objectKey: string) =>
        objectKey === upload.objectKey ? source : {}
      )
    }
    const storage = { bucket: vi.fn(() => bucket) }
    const store = new GcsSkillPackageObjectStore(
      'private-skill-packages',
      storage as unknown as Storage
    )

    await expect(
      store.publishUpload({
        upload: { ...upload, archiveSha256: null },
        ownerTenantId,
        archiveSha256,
        packageDigest
      })
    ).resolves.toMatchObject({ generation: '8' })
    expect(source.copy).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        metadata: {
          'archive-sha256': archiveSha256,
          'package-digest': packageDigest
        }
      })
    )
  })

  it('uses distinct immutable object keys for the same archive in different tenants', async () => {
    const published = { getMetadata: vi.fn(async () => [{ generation: '8' }]) }
    const source = { copy: vi.fn(async () => [published]) }
    const bucket = {
      file: vi.fn((objectKey: string) =>
        objectKey === upload.objectKey ? source : {}
      )
    }
    const storage = { bucket: vi.fn(() => bucket) }
    const store = new GcsSkillPackageObjectStore(
      'private-skill-packages',
      storage as unknown as Storage
    )

    const first = await store.publishUpload({
      upload,
      ownerTenantId,
      archiveSha256,
      packageDigest
    })
    const second = await store.publishUpload({
      upload,
      ownerTenantId: 'org:tenant-2',
      archiveSha256,
      packageDigest
    })

    expect(first.objectKey).not.toBe(second.objectKey)
    expect(first.objectKey).toBe(publishedObjectKey)
    expect(second.objectKey).toContain(
      createHash('sha256').update('org:tenant-2').digest('hex')
    )
  })

  it('reuses an existing final object only when generation metadata proves identity', async () => {
    const { store, destination } = existingObjectFixture({
      generation: '9',
      metadata: {
        'archive-sha256': archiveSha256,
        'package-digest': packageDigest
      }
    })

    await expect(
      store.publishUpload({
        upload,
        ownerTenantId,
        archiveSha256,
        packageDigest
      })
    ).resolves.toEqual({
      objectKey: publishedObjectKey,
      generation: '9'
    })
    expect(destination.getMetadata).toHaveBeenCalledOnce()
  })

  it.each([
    [
      'missing generation',
      {
        metadata: {
          'archive-sha256': archiveSha256,
          'package-digest': packageDigest
        }
      }
    ],
    [
      'archive mismatch',
      {
        generation: '9',
        metadata: {
          'archive-sha256': 'c'.repeat(64),
          'package-digest': packageDigest
        }
      }
    ],
    [
      'package mismatch',
      {
        generation: '9',
        metadata: {
          'archive-sha256': archiveSha256,
          'package-digest': 'c'.repeat(64)
        }
      }
    ]
  ])(
    'fails closed without disclosing existing-object identity for %s',
    async (_case, metadata) => {
      const { store } = existingObjectFixture(metadata)

      await expect(
        store.publishUpload({
          upload,
          ownerTenantId,
          archiveSha256,
          packageDigest
        })
      ).rejects.toThrow('skill_package_existing_object_identity_mismatch')
    }
  )

  it('discovers abandoned copies only when every durable identity field matches', async () => {
    const getMetadata = vi.fn(async () => [
      {
        name: publishedObjectKey,
        generation: '9',
        size: upload.compressedBytes,
        contentType: SKILL_PACKAGE_CONTENT_TYPE,
        metadata: {
          'archive-sha256': archiveSha256,
          'package-digest': packageDigest
        }
      }
    ])
    const storage = {
      bucket: vi.fn(() => ({ file: vi.fn(() => ({ getMetadata })) }))
    }
    const store = new GcsSkillPackageObjectStore(
      'private-skill-packages',
      storage as unknown as Storage
    )
    const identity = {
      objectKey: publishedObjectKey,
      archiveSha256,
      packageDigest,
      compressedBytes: upload.compressedBytes
    }

    await expect(store.readPublishedObject(identity)).resolves.toEqual({
      objectKey: publishedObjectKey,
      generation: '9'
    })
    await expect(
      store.readPublishedObject({ ...identity, compressedBytes: upload.compressedBytes + 1 })
    ).rejects.toThrow('skill_package_recovery_identity_mismatch')
  })
})

describe('GcsSkillPackageObjectStore signed grants', () => {
  it('binds the signed upload length to the declared compressed bytes', async () => {
    const generateSignedPostPolicyV4 = vi.fn(async () => [
      { url: 'https://storage.test', fields: {} }
    ])
    const storage = {
      bucket: vi.fn(() => ({
        file: vi.fn(() => ({ generateSignedPostPolicyV4 }))
      }))
    }
    const store = new GcsSkillPackageObjectStore(
      'private-skill-packages',
      storage as unknown as Storage
    )

    await store.createUploadPolicy({
      uploadId: 'upload_1',
      archiveSha256,
      compressedBytes: 123,
      expiresAt: new Date('2030-01-01T00:00:00Z')
    })

    expect(generateSignedPostPolicyV4).toHaveBeenCalledWith(
      expect.objectContaining({ conditions: [['content-length-range', 123, 123]] })
    )
  })

  it.each([
    ['upload', 'generateSignedPostPolicyV4'],
    ['download', 'getSignedUrl']
  ] as const)(
    'maps private %s signing errors to a stable category',
    async (kind, method) => {
      const file = {
        [method]: vi.fn(async () =>
          Promise.reject(new Error('/private/key.json'))
        )
      }
      const storage = { bucket: vi.fn(() => ({ file: vi.fn(() => file) })) }
      const store = new GcsSkillPackageObjectStore(
        'private-skill-packages',
        storage as unknown as Storage
      )

      const operation =
        kind === 'upload'
          ? store.createUploadPolicy({
              uploadId: 'upload_1',
              archiveSha256,
              compressedBytes: 100,
              expiresAt: new Date('2030-01-01T00:00:00Z')
            })
          : store.createDownloadGrant({
              objectKey: 'packages/v1/package.tar.gz',
              generation: '8',
              filename: 'skill.tar.gz',
              expiresAt: new Date('2030-01-01T00:00:00Z')
            })

      await expect(operation).rejects.toThrow('skill_package_signing_failed')
    }
  )
})

describe('GcsSkillPackageObjectStore generation pinning', () => {
  it('never falls back from the recorded immutable generation', async () => {
    const createReadStream = vi.fn(() => 'stream')
    const getSignedUrl = vi.fn(async () => ['https://storage.test/signed'])
    const remove = vi.fn(async () => undefined)
    const file = vi.fn(
      (_objectKey: string, options?: { generation?: string }) => ({
        createReadStream,
        getSignedUrl,
        delete: remove,
        options
      })
    )
    const storage = { bucket: vi.fn(() => ({ file })) }
    const store = new GcsSkillPackageObjectStore(
      'private-skill-packages',
      storage as unknown as Storage
    )

    expect(store.createUploadReadStream(upload)).toBe('stream')
    await store.createDownloadGrant({
      objectKey: 'packages/v1/package.tar.gz',
      generation: '8',
      filename: 'skill.tar.gz',
      expiresAt: new Date('2030-01-01T00:00:00Z')
    })
    await store.deleteUpload(upload)
    await store.deletePublishedObject({
      objectKey: 'packages/v1/package.tar.gz',
      generation: '8'
    })

    expect(file).toHaveBeenNthCalledWith(1, upload.objectKey, {
      generation: '3'
    })
    expect(file).toHaveBeenNthCalledWith(2, 'packages/v1/package.tar.gz', {
      generation: '8'
    })
    expect(file).toHaveBeenNthCalledWith(3, upload.objectKey, {
      generation: '3'
    })
    expect(file).toHaveBeenNthCalledWith(4, 'packages/v1/package.tar.gz', {
      generation: '8'
    })
    expect(remove).toHaveBeenNthCalledWith(1, { ifGenerationMatch: '3' })
    expect(remove).toHaveBeenNthCalledWith(2, { ifGenerationMatch: '8' })
  })
})

describe('GcsSkillPackageObjectStore soft-delete recovery', () => {
  const identity = {
    objectKey: publishedObjectKey,
    generation: '8',
    archiveSha256,
    packageDigest,
    compressedBytes: 100
  }
  const metadata = (generation: string, softDeleteTime?: string) => ({
    name: publishedObjectKey,
    generation,
    size: '100',
    contentType: SKILL_PACKAGE_CONTENT_TYPE,
    metadata: {
      'archive-sha256': archiveSha256,
      'package-digest': packageDigest
    },
    ...(softDeleteTime ? { softDeleteTime } : {})
  })

  it('restores only when no live generation exists and verifies the new identity', async () => {
    const live = {
      getMetadata: vi
        .fn()
        .mockRejectedValueOnce({ code: 404 })
        .mockResolvedValueOnce([metadata('9')]),
      restore: vi.fn(async () => undefined)
    }
    const bucket = {
      file: vi.fn(() => live),
      getFiles: vi.fn(async () => [
        [
          {
            name: publishedObjectKey,
            metadata: metadata('8', '2026-08-12T00:00:00Z')
          }
        ]
      ])
    }
    const storage = { bucket: vi.fn(() => bucket) }
    const store = new GcsSkillPackageObjectStore(
      'private-skill-packages',
      storage as unknown as Storage
    )

    await expect(store.restorePublishedObject(identity)).resolves.toEqual({
      objectKey: publishedObjectKey,
      generation: '9',
      alreadyLive: false
    })
    expect(live.restore).toHaveBeenCalledWith({
      generation: 8,
      ifGenerationMatch: 0,
      projection: 'noAcl'
    })
  })

  it('resumes from an already-restored matching live generation', async () => {
    const live = { getMetadata: vi.fn(async () => [metadata('9')]) }
    const storage = { bucket: vi.fn(() => ({ file: vi.fn(() => live) })) }
    const store = new GcsSkillPackageObjectStore(
      'private-skill-packages',
      storage as unknown as Storage
    )

    await expect(store.restorePublishedObject(identity)).resolves.toEqual({
      objectKey: publishedObjectKey,
      generation: '9',
      alreadyLive: true
    })
  })

  it('rejects a restored generation with different immutable metadata and removes it', async () => {
    const remove = vi.fn(async () => undefined)
    const live = {
      getMetadata: vi
        .fn()
        .mockRejectedValueOnce({ code: 404 })
        .mockResolvedValueOnce([
          {
            ...metadata('9'),
            metadata: {
              'archive-sha256': 'c'.repeat(64),
              'package-digest': packageDigest
            }
          }
        ]),
      restore: vi.fn(async () => undefined),
      delete: remove
    }
    const bucket = {
      file: vi.fn(() => live),
      getFiles: vi.fn(async () => [
        [
          {
            name: publishedObjectKey,
            metadata: metadata('8', '2026-08-12T00:00:00Z')
          }
        ]
      ])
    }
    const storage = { bucket: vi.fn(() => bucket) }
    const store = new GcsSkillPackageObjectStore(
      'private-skill-packages',
      storage as unknown as Storage
    )

    await expect(store.restorePublishedObject(identity)).rejects.toThrow(
      'skill_package_recovery_identity_mismatch'
    )
    expect(remove).toHaveBeenCalledWith({ ifGenerationMatch: '9' })
  })
})
