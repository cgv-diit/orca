import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ArtifactMetadata } from './artifact-metadata.js'
import type { ArtifactCreateIdempotencyRecord } from './artifact-create-idempotency.js'
import {
  ARTIFACT_OWNER_SNAPSHOT_METADATA_KEY,
  artifactOwnerIndexFileName,
  artifactOwnerStorageKey,
  encodeArtifactOwnerSnapshot
} from './artifact-owner-index.js'
import { ArtifactStoreConflictError } from './artifact-store.js'
import { GcsArtifactStore } from './gcs-artifact-store.js'

const storage = vi.hoisted(() => ({
  delete: vi.fn(),
  download: vi.fn(),
  getFiles: vi.fn(),
  getMetadata: vi.fn(),
  save: vi.fn()
}))

vi.mock('@google-cloud/storage', () => ({
  Storage: class {
    bucket() {
      return {
        file: (name: string, options?: unknown) => ({
          delete: (deleteOptions: unknown) => storage.delete(name, deleteOptions),
          download: () => storage.download(name, options),
          getMetadata: () => storage.getMetadata(name),
          save: (data: unknown, saveOptions: unknown) => storage.save(name, data, saveOptions)
        }),
        getFiles: storage.getFiles
      }
    }
  }
}))

describe('GcsArtifactStore', () => {
  beforeEach(() => {
    storage.delete.mockReset()
    storage.delete.mockResolvedValue(undefined)
    storage.download.mockReset()
    storage.getFiles.mockReset()
    storage.getMetadata.mockReset()
    storage.save.mockReset()
  })

  it('skips owner-index entries whose metadata was already removed', async () => {
    const ownerUserId = 'usr_test'
    const active = metadata('active')
    const missing = metadata('missing')
    const prefix = `owners/${artifactOwnerStorageKey(ownerUserId)}/`
    storage.getFiles.mockResolvedValue([
      [active, missing].map((entry) => ({
        name: `${prefix}${artifactOwnerIndexFileName(entry)}`
      }))
    ])
    storage.download.mockImplementation(async (name: string) => {
      if (name.includes('/missing/')) {
        throw { code: 404 }
      }
      return [Buffer.from(JSON.stringify(active))]
    })

    await expect(new GcsArtifactStore('bucket').listMetadata(ownerUserId)).resolves.toEqual({
      metadata: [active]
    })
  })

  it('lists from owner-index snapshots without per-artifact metadata reads', async () => {
    const active = metadata('active')
    const prefix = `owners/${artifactOwnerStorageKey('usr_test')}/`
    storage.getFiles.mockResolvedValue([
      [
        {
          name: `${prefix}${artifactOwnerIndexFileName(active)}`,
          metadata: {
            metadata: {
              [ARTIFACT_OWNER_SNAPSHOT_METADATA_KEY]: encodeArtifactOwnerSnapshot(active)
            }
          }
        }
      ],
      null
    ])

    await expect(new GcsArtifactStore('bucket').listMetadata('usr_test')).resolves.toEqual({
      metadata: [active]
    })
    expect(storage.download).not.toHaveBeenCalled()
  })

  it('generation-fences resumable create-idempotency records', async () => {
    const keyHash = 'a'.repeat(64)
    const record: ArtifactCreateIdempotencyRecord = {
      version: 1,
      status: 'pending',
      requestDigest: 'b'.repeat(64),
      slug: 'artifact',
      editToken: 'ocet_test',
      createdAt: '2026-08-07T00:00:00.000Z',
      expiresAt: '2026-09-06T00:00:00.000Z'
    }
    storage.getMetadata.mockResolvedValue([{ generation: '42' }])
    storage.download.mockResolvedValue([Buffer.from(JSON.stringify(record))])
    const store = new GcsArtifactStore('bucket')

    await expect(store.readCreateIdempotency('usr_test', keyHash)).resolves.toEqual({
      record,
      revision: '42'
    })
    await expect(store.writeCreateIdempotency('usr_test', keyHash, record, '42')).resolves.toBe(true)
    await expect(store.deleteCreateIdempotency('usr_test', keyHash, '43')).resolves.toBe(true)

    const path = `create-idempotency/${artifactOwnerStorageKey('usr_test')}/${keyHash}.json`
    expect(storage.download).toHaveBeenCalledWith(path, { generation: '42' })
    expect(storage.save).toHaveBeenCalledWith(
      path,
      expect.any(String),
      expect.objectContaining({ preconditionOpts: { ifGenerationMatch: '42' } })
    )
    expect(storage.delete).toHaveBeenCalledWith(path, { ifGenerationMatch: '43' })
  })

  it('uses object generations to reject stale metadata mutations', async () => {
    storage.save.mockImplementation(async (name: string) => {
      if (name.endsWith('/metadata.json')) {
        throw { code: 412 }
      }
    })

    await expect(
      new GcsArtifactStore('bucket').writeMetadata('active', metadata('active'), '42')
    ).resolves.toBe(false)
    expect(storage.save).toHaveBeenCalledWith(
      'artifacts/active/metadata.json',
      expect.any(String),
      expect.objectContaining({ preconditionOpts: { ifGenerationMatch: '42' } })
    )
  })

  it('rejects traversal slugs before constructing storage object names', async () => {
    const store = new GcsArtifactStore('bucket')

    await expect(store.read('../outside')).rejects.toThrow('Artifact slug is invalid.')
    expect(storage.download).not.toHaveBeenCalled()
  })

  it('reads the exact metadata generation used as the mutation revision', async () => {
    const active = metadata('active')
    storage.getMetadata.mockResolvedValue([{ generation: '42' }])
    storage.download.mockImplementation(async (name: string, options?: unknown) => {
      if (name.endsWith('metadata.json')) {
        expect(options).toEqual({ generation: '42' })
        return [Buffer.from(JSON.stringify(active))]
      }
      return [Buffer.from('<h1>Active</h1>')]
    })

    await expect(new GcsArtifactStore('bucket').readForMutation('active')).resolves.toEqual({
      metadata: active,
      revision: '42'
    })
  })

  it('retries when a generation is replaced between metadata lookup and download', async () => {
    const active = metadata('active')
    storage.getMetadata
      .mockResolvedValueOnce([{ generation: '41' }])
      .mockResolvedValueOnce([{ generation: '42' }])
    storage.download
      .mockRejectedValueOnce({ code: 404 })
      .mockResolvedValueOnce([Buffer.from(JSON.stringify(active))])

    await expect(new GcsArtifactStore('bucket').readForMutation('active')).resolves.toEqual({
      metadata: active,
      revision: '42'
    })
  })

  it('returns a conflict after repeated generation replacement', async () => {
    storage.getMetadata.mockResolvedValue([{ generation: '42' }])
    storage.download.mockRejectedValue({ code: 404 })

    await expect(new GcsArtifactStore('bucket').readForMutation('active')).rejects.toBeInstanceOf(
      ArtifactStoreConflictError
    )
    expect(storage.getMetadata).toHaveBeenCalledTimes(3)
  })

  it('keeps winning metadata paired with its immutable content during racing updates', async () => {
    const contents = new Map<string, string>()
    let committedMetadata: ArtifactMetadata | undefined
    let contentSaveCount = 0
    let releaseContentSaves!: () => void
    const contentSavesStarted = new Promise<void>((resolve) => {
      releaseContentSaves = resolve
    })
    storage.save.mockImplementation(async (name: string, data: unknown) => {
      if (name.includes('/artifact-')) {
        contents.set(name, String(data))
        contentSaveCount += 1
        if (contentSaveCount === 2) {
          releaseContentSaves()
        }
        await contentSavesStarted
      } else if (name.endsWith('/metadata.json')) {
        if (committedMetadata) {
          throw { code: 412 }
        }
        committedMetadata = JSON.parse(String(data)) as ArtifactMetadata
      }
    })
    storage.delete.mockImplementation(async (name: string) => {
      contents.delete(name)
    })
    storage.download.mockImplementation(async (name: string) => {
      if (name.endsWith('/metadata.json')) {
        return [Buffer.from(JSON.stringify(committedMetadata))]
      }
      return [Buffer.from(contents.get(name) ?? '')]
    })
    const first = { ...metadata('active'), title: 'First' }
    const second = { ...metadata('active'), title: 'Second' }
    const store = new GcsArtifactStore('bucket')

    const results = await Promise.all([
      store.write('active', '<h1>First</h1>', first, '42'),
      store.write('active', '<h1>Second</h1>', second, '42')
    ])

    expect(results.filter(Boolean)).toHaveLength(1)
    const stored = await store.read('active')
    expect(stored?.metadata.title).toBe(committedMetadata?.title)
    expect(stored?.html).toBe(
      committedMetadata?.title === 'First' ? '<h1>First</h1>' : '<h1>Second</h1>'
    )
  })

  it('does not publish staged content when the metadata commit fails', async () => {
    const oldRevision = '0'.repeat(32)
    const current = { ...metadata('active'), contentRevision: oldRevision }
    const contents = new Map([[`artifacts/active/artifact-${oldRevision}.html`, '<h1>Old</h1>']])
    storage.save.mockImplementation(async (name: string, data: unknown) => {
      if (name.includes('/artifact-')) {
        contents.set(name, String(data))
      } else if (name.endsWith('/metadata.json')) {
        throw { code: 500 }
      }
    })
    storage.delete.mockImplementation(async (name: string) => {
      contents.delete(name)
    })
    storage.download.mockImplementation(async (name: string) => {
      if (name.endsWith('/metadata.json')) {
        return [Buffer.from(JSON.stringify(current))]
      }
      return [Buffer.from(contents.get(name) ?? '')]
    })
    const store = new GcsArtifactStore('bucket')

    await expect(
      store.write('active', '<h1>New</h1>', { ...current, title: 'New' }, '42')
    ).rejects.toMatchObject({ code: 500 })
    await expect(store.read('active')).resolves.toEqual({ metadata: current, html: '<h1>Old</h1>' })
    expect([...contents.keys()]).toEqual([`artifacts/active/artifact-${oldRevision}.html`])
  })

  it('reconciles an error response after metadata was committed', async () => {
    let current = metadata('active')
    storage.save.mockImplementation(async (name: string, data: unknown) => {
      if (name.endsWith('/metadata.json')) {
        current = JSON.parse(String(data)) as ArtifactMetadata
        throw { code: 500 }
      }
    })
    storage.download.mockImplementation(async (name: string) => {
      if (name.endsWith('/metadata.json')) {
        return [Buffer.from(JSON.stringify(current))]
      }
      return [Buffer.from('<h1>New</h1>')]
    })

    await expect(
      new GcsArtifactStore('bucket').write(
        'active',
        '<h1>New</h1>',
        { ...current, title: 'New' },
        '42'
      )
    ).resolves.toBe(true)
    expect(storage.delete).not.toHaveBeenCalled()
  })

  it('uses a cursor after the strict 250-entry tombstone scan budget', async () => {
    const ownerUserId = 'usr_test'
    const prefix = `owners/${artifactOwnerStorageKey(ownerUserId)}/`
    const deleted = Array.from({ length: 250 }, (_, index) => ({
      ...metadata(`deleted-${index}`),
      deletedAt: '2026-08-07T00:00:00.000Z'
    }))
    const live = { ...metadata('live'), expiresAt: '2099-01-01T00:00:00.000Z' }
    storage.getFiles
      .mockResolvedValueOnce([
        [
          ...deleted.map((entry) => ({ name: `${prefix}${artifactOwnerIndexFileName(entry)}` })),
          { name: `${prefix}${artifactOwnerIndexFileName(live)}` }
        ],
        null
      ])
      .mockResolvedValueOnce([[{ name: `${prefix}${artifactOwnerIndexFileName(live)}` }], null])
    const bySlug = new Map([...deleted, live].map((entry) => [entry.slug, entry]))
    storage.download.mockImplementation(async (name: string) => {
      const slug = name.split('/')[1]
      return [Buffer.from(JSON.stringify(bySlug.get(slug!)!))]
    })

    const store = new GcsArtifactStore('bucket')
    const first = await store.listMetadata(ownerUserId)
    const second = await store.listMetadata(ownerUserId, first.nextCursor)

    expect(first.metadata).toEqual([])
    expect(first.nextCursor).toBeTypeOf('string')
    expect(second.metadata).toEqual([live])
    expect(storage.getFiles).toHaveBeenCalledTimes(2)
  })

  it('counts malformed markers toward the scan budget', async () => {
    const ownerUserId = 'usr_test'
    const prefix = `owners/${artifactOwnerStorageKey(ownerUserId)}/`
    const live = { ...metadata('live'), expiresAt: '2099-01-01T00:00:00.000Z' }
    const malformed = Array.from({ length: 250 }, (_, index) => ({
      name: `${prefix}${String(index).padStart(3, '0')} malformed`
    }))
    const liveFile = { name: `${prefix}${artifactOwnerIndexFileName(live)}` }
    storage.getFiles
      .mockResolvedValueOnce([[...malformed, liveFile], null])
      .mockResolvedValueOnce([[liveFile], null])
    storage.download.mockResolvedValue([Buffer.from(JSON.stringify(live))])

    const store = new GcsArtifactStore('bucket')
    const first = await store.listMetadata(ownerUserId)
    const second = await store.listMetadata(ownerUserId, first.nextCursor)

    expect(first.metadata).toEqual([])
    expect(first.nextCursor).toBeTypeOf('string')
    expect(second.metadata).toEqual([live])
    expect(storage.download).toHaveBeenCalledOnce()
  })
})

function metadata(slug: string): ArtifactMetadata {
  return {
    version: 1,
    slug,
    title: null,
    originalFileName: `${slug}.html`,
    sourceContentType: 'text/html',
    renderedContentType: 'text/html',
    createdAt: '2026-08-07T00:00:00.000Z',
    updatedAt: '2026-08-07T00:00:00.000Z',
    expiresAt: '2099-09-06T00:00:00.000Z',
    byteSize: 1,
    ownerUserId: 'usr_test',
    ownerProfileId: 'prof_test',
    editTokenHash: 'hash',
    deletedAt: null
  }
}
