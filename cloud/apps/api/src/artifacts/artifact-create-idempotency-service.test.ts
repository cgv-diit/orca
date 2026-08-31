import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loadConfig } from '../config.js'
import {
  artifactCreateIdempotencyStorageKey,
  type ArtifactCreateIdempotencyRecord
} from './artifact-create-idempotency.js'
import { ArtifactService } from './artifact-service.js'
import type { ArtifactMetadata } from './artifact-metadata.js'
import type { ArtifactStore } from './artifact-store.js'
import { FileArtifactStore } from './file-artifact-store.js'

const owner = { userId: 'usr_test', profileId: 'prof_test' }
const directories: string[] = []

afterEach(async () => {
  await Promise.all(directories.splice(0).map((path) => rm(path, { force: true, recursive: true })))
})

describe('ArtifactService create idempotency', () => {
  it('replays the committed result after the completion response is lost', async () => {
    const store = new InterceptedFileStore(await fileStore())
    store.loseFirstCompletion = true
    const service = createService(store)
    const input = { content: '<h1>Lost response</h1>', fileName: 'lost.html' }

    await expect(service.create(input, owner, 'lost-response')).rejects.toThrow('lost response')
    const replay = await service.create(input, owner, 'lost-response')
    const listed = await service.list(owner)

    expect(replay.artifact.slug).toBeTypeOf('string')
    expect(listed.artifacts.map((entry) => entry.artifact.slug)).toEqual([replay.artifact.slug])
  })

  it('retains the completed result after deletion so delayed retries cannot recreate', async () => {
    const store = new InterceptedFileStore(await fileStore())
    const service = createService(store)
    const input = { content: '<h1>Cleanup</h1>', fileName: 'cleanup.html' }
    const created = await service.create(
      input,
      owner,
      'cleanup-key'
    )

    await service.delete(created.artifact.slug, owner)
    const replay = await service.create(input, owner, 'cleanup-key')
    const listed = await service.list(owner)

    expect(replay).toEqual(created)
    expect(listed.artifacts).toEqual([])
    await expect(
      store.readCreateIdempotency(owner.userId, artifactCreateIdempotencyStorageKey('cleanup-key'))
    ).resolves.toMatchObject({ record: { status: 'complete', slug: created.artifact.slug } })
  })

  it('bounds repeated record-claim conflicts', async () => {
    const store = new InterceptedFileStore(await fileStore())
    store.alwaysConflict = true
    const service = createService(store)

    await expect(
      service.create(
        { content: '<h1>Conflict</h1>', fileName: 'conflict.html' },
        owner,
        'busy-key'
      )
    ).rejects.toMatchObject({ statusCode: 409, code: 'idempotency_conflict' })
    expect(store.claimAttempts).toBe(6)
  })
})

class InterceptedFileStore implements ArtifactStore {
  loseFirstCompletion = false
  alwaysConflict = false
  claimAttempts = 0

  constructor(private readonly delegate: FileArtifactStore) {}

  listMetadata(ownerUserId: string, cursor?: string) {
    return this.delegate.listMetadata(ownerUserId, cursor)
  }

  readCreateIdempotency(ownerUserId: string, keyHash: string) {
    if (this.alwaysConflict) return Promise.resolve(null)
    return this.delegate.readCreateIdempotency(ownerUserId, keyHash)
  }

  async writeCreateIdempotency(
    ownerUserId: string,
    keyHash: string,
    record: ArtifactCreateIdempotencyRecord,
    expectedRevision: string | null
  ): Promise<boolean> {
    if (expectedRevision === null) this.claimAttempts += 1
    if (this.alwaysConflict) return false
    const committed = await this.delegate.writeCreateIdempotency(
      ownerUserId,
      keyHash,
      record,
      expectedRevision
    )
    if (committed && record.status === 'complete' && this.loseFirstCompletion) {
      this.loseFirstCompletion = false
      throw new Error('lost response')
    }
    return committed
  }

  deleteCreateIdempotency(ownerUserId: string, keyHash: string, expectedRevision: string) {
    return this.delegate.deleteCreateIdempotency(ownerUserId, keyHash, expectedRevision)
  }

  read(slug: string) {
    return this.delegate.read(slug)
  }

  readMetadata(slug: string) {
    return this.delegate.readMetadata(slug)
  }

  readForMutation(slug: string) {
    return this.delegate.readForMutation(slug)
  }

  write(
    slug: string,
    html: string,
    metadata: ArtifactMetadata,
    expectedRevision: string | null
  ) {
    return this.delegate.write(slug, html, metadata, expectedRevision)
  }

  writeMetadata(slug: string, metadata: ArtifactMetadata, expectedRevision: string) {
    return this.delegate.writeMetadata(slug, metadata, expectedRevision)
  }

  syncOwnerIndex(metadata: ArtifactMetadata) {
    return this.delegate.syncOwnerIndex(metadata)
  }
}

function createService(store: ArtifactStore): ArtifactService {
  return new ArtifactService(
    loadConfig({ ORCA_ENV: 'staging', ORCA_SHARE_BASE_URL: 'https://share.test' }),
    store
  )
}

async function fileStore(): Promise<FileArtifactStore> {
  const directory = await mkdtemp(join(tmpdir(), 'orca-cloud-idempotency-'))
  directories.push(directory)
  return new FileArtifactStore(directory)
}
