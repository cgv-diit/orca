import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { loadConfig } from '../config.js'
import type { ArtifactMetadata } from './artifact-metadata.js'
import type { ArtifactCreateIdempotencyRecord } from './artifact-create-idempotency.js'
import { ArtifactService } from './artifact-service.js'
import type { ArtifactStore, MutableArtifact, StoredArtifact } from './artifact-store.js'

describe('ArtifactService mutation consistency', () => {
  it('does not let an in-flight update resurrect a deleted artifact', async () => {
    const editToken = 'ocet_test'
    const store = new PausedUpdateStore(metadata(editToken))
    const service = new ArtifactService(
      loadConfig({ ORCA_ENV: 'staging', ORCA_SHARE_BASE_URL: 'https://share.test' }),
      store
    )

    const update = service.update(
      'artifact',
      { userId: 'usr_test', profileId: 'prof_test' },
      editToken,
      {
        content: '<h1>Updated</h1>',
        fileName: 'artifact.html'
      }
    )
    await store.updateStarted

    await expect(
      service.delete('artifact', { userId: 'usr_test', profileId: 'prof_test' })
    ).resolves.toBeUndefined()
    store.resumeUpdate()

    await expect(update).rejects.toMatchObject({
      statusCode: 409,
      code: 'artifact_conflict'
    })
    expect(store.current.metadata.deletedAt).not.toBeNull()
  })
})

class PausedUpdateStore implements ArtifactStore {
  current: StoredArtifact & { revision: string }
  readonly updateStarted: Promise<void>
  private signalUpdateStarted!: () => void
  private continueUpdate!: () => void
  private readonly updateGate: Promise<void>

  constructor(metadataValue: ArtifactMetadata) {
    this.current = { metadata: metadataValue, html: '<h1>Original</h1>', revision: '1' }
    this.updateStarted = new Promise((resolve) => {
      this.signalUpdateStarted = resolve
    })
    this.updateGate = new Promise((resolve) => {
      this.continueUpdate = resolve
    })
  }

  resumeUpdate(): void {
    this.continueUpdate()
  }

  async listMetadata() {
    return { metadata: [this.current.metadata] }
  }

  async readCreateIdempotency() {
    return null
  }

  async writeCreateIdempotency(
    _ownerUserId: string,
    _keyHash: string,
    _record: ArtifactCreateIdempotencyRecord,
    _expectedRevision: string | null
  ): Promise<boolean> {
    return false
  }

  async deleteCreateIdempotency(): Promise<boolean> {
    return false
  }

  async syncOwnerIndex(): Promise<void> {}

  async read(): Promise<StoredArtifact> {
    return structuredClone(this.current)
  }

  async readMetadata(): Promise<ArtifactMetadata> {
    return structuredClone(this.current.metadata)
  }

  async readForMutation(): Promise<MutableArtifact> {
    return structuredClone(this.current)
  }

  async write(
    _slug: string,
    html: string,
    metadataValue: ArtifactMetadata,
    expectedRevision: string | null
  ): Promise<boolean> {
    this.signalUpdateStarted()
    await this.updateGate
    if (expectedRevision !== this.current.revision) {
      return false
    }
    this.current = {
      metadata: metadataValue,
      html,
      revision: String(Number(this.current.revision) + 1)
    }
    return true
  }

  async writeMetadata(
    _slug: string,
    metadataValue: ArtifactMetadata,
    expectedRevision: string
  ): Promise<boolean> {
    if (expectedRevision !== this.current.revision) {
      return false
    }
    this.current = {
      ...this.current,
      metadata: metadataValue,
      revision: String(Number(this.current.revision) + 1)
    }
    return true
  }
}

function metadata(editToken: string): ArtifactMetadata {
  return {
    version: 1,
    slug: 'artifact',
    title: null,
    originalFileName: 'artifact.html',
    sourceContentType: 'text/html',
    renderedContentType: 'text/html',
    createdAt: '2026-08-07T00:00:00.000Z',
    updatedAt: '2026-08-07T00:00:00.000Z',
    expiresAt: '2026-09-06T00:00:00.000Z',
    byteSize: 17,
    ownerUserId: 'usr_test',
    ownerProfileId: 'prof_test',
    editTokenHash: createHash('sha256').update(editToken).digest('hex'),
    deletedAt: null
  }
}
