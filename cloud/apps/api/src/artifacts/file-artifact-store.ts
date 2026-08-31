import { createHash, randomBytes } from 'node:crypto'
import { mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { ArtifactMetadata } from './artifact-metadata.js'
import type { ArtifactCreateIdempotencyRecord } from './artifact-create-idempotency.js'
import { withFileArtifactMutationLock } from './file-artifact-mutation-lock.js'
import {
  ARTIFACT_OWNER_PAGE_SIZE,
  ARTIFACT_OWNER_SCAN_LIMIT,
  artifactOwnerIndexFileName,
  artifactOwnerStorageKey,
  artifactSlugFromOwnerIndexFileName,
  decodeArtifactOwnerSnapshot,
  decodeArtifactOwnerCursor,
  encodeArtifactOwnerSnapshot,
  encodeArtifactOwnerCursor
} from './artifact-owner-index.js'
import {
  artifactContentFileName,
  ArtifactStoreCursorError,
  isListableArtifactMetadata,
  type ArtifactStore,
  type StoredArtifact
} from './artifact-store.js'
import { assertArtifactSlug } from './artifact-slug.js'

const METADATA_READ_CONCURRENCY = 16

export class FileArtifactStore implements ArtifactStore {
  constructor(private readonly rootDir: string) {}

  async listMetadata(ownerUserId: string, cursor?: string) {
    const after = cursor ? decodeArtifactOwnerCursor(cursor, ownerUserId) : undefined
    if (cursor && !after) {
      throw new ArtifactStoreCursorError('Artifact cursor is invalid.')
    }
    let entries
    try {
      entries = await readdir(this.ownerIndexDir(ownerUserId), { withFileTypes: true })
    } catch (error) {
      if (isNotFound(error)) {
        return { metadata: [] }
      }
      throw error
    }

    const candidates = entries
      .filter((entry) => entry.isFile())
      .sort((left, right) => comparePositions(left.name, right.name))
      .filter((entry) => !after || entry.name > after)
      .map((entry) => ({ name: entry.name, slug: artifactSlugFromOwnerIndexFileName(entry.name) }))
      .slice(0, ARTIFACT_OWNER_SCAN_LIMIT + 1)
    const metadata: ArtifactMetadata[] = []
    const now = Date.now()
    let scannedEntries = 0
    let lastPosition: string | undefined
    while (
      scannedEntries < Math.min(candidates.length, ARTIFACT_OWNER_SCAN_LIMIT) &&
      metadata.length < ARTIFACT_OWNER_PAGE_SIZE
    ) {
      const batchSize = Math.min(
        METADATA_READ_CONCURRENCY,
        ARTIFACT_OWNER_PAGE_SIZE - metadata.length,
        ARTIFACT_OWNER_SCAN_LIMIT - scannedEntries
      )
      const batchEntries = candidates.slice(scannedEntries, scannedEntries + batchSize)
      const batch = await Promise.all(
        batchEntries.map((entry) =>
          entry.slug
            ? this.readOwnerIndexMetadata(ownerUserId, entry.name, entry.slug)
            : Promise.resolve(null)
        )
      )
      for (let index = 0; index < batch.length; index += 1) {
        scannedEntries += 1
        lastPosition = batchEntries[index]!.name
        const artifact = batch[index]
        if (artifact && isListableArtifactMetadata(artifact, ownerUserId, now)) {
          metadata.push(artifact)
        }
      }
    }
    const hasMore = scannedEntries < candidates.length
    return {
      metadata,
      ...(hasMore && lastPosition
        ? { nextCursor: encodeArtifactOwnerCursor(ownerUserId, lastPosition) }
        : {})
    }
  }

  async readCreateIdempotency(ownerUserId: string, keyHash: string) {
    const path = this.createIdempotencyPath(ownerUserId, keyHash)
    try {
      const json = await readFile(path, 'utf8')
      return {
        record: JSON.parse(json) as ArtifactCreateIdempotencyRecord,
        revision: metadataRevision(json)
      }
    } catch (error) {
      if (isNotFound(error)) {
        return null
      }
      throw error
    }
  }

  writeCreateIdempotency(
    ownerUserId: string,
    keyHash: string,
    record: ArtifactCreateIdempotencyRecord,
    expectedRevision: string | null
  ): Promise<boolean> {
    return withFileArtifactMutationLock(this.rootDir, `create:${ownerUserId}:${keyHash}`, async () => {
      const path = this.createIdempotencyPath(ownerUserId, keyHash)
      if (!(await this.matchesFileRevision(path, expectedRevision))) {
        return false
      }
      await mkdir(this.createIdempotencyDir(ownerUserId), { recursive: true })
      await writeJsonAtomically(path, record)
      return true
    })
  }

  deleteCreateIdempotency(
    ownerUserId: string,
    keyHash: string,
    expectedRevision: string
  ): Promise<boolean> {
    return withFileArtifactMutationLock(this.rootDir, `create:${ownerUserId}:${keyHash}`, async () => {
      const path = this.createIdempotencyPath(ownerUserId, keyHash)
      if (!(await this.matchesFileRevision(path, expectedRevision))) {
        return false
      }
      await unlink(path).catch((error: unknown) => {
        if (!isNotFound(error)) throw error
      })
      return true
    })
  }

  async read(slug: string): Promise<StoredArtifact | null> {
    try {
      const metadataJson = await readFile(this.pathFor(slug, 'metadata.json'), 'utf8')
      const metadata = JSON.parse(metadataJson) as ArtifactMetadata
      const html = await readFile(this.pathFor(slug, artifactContentFileName(metadata)), 'utf8')

      return {
        metadata,
        html
      }
    } catch (error) {
      if (isNotFound(error)) {
        return null
      }
      throw error
    }
  }

  async readMetadata(slug: string): Promise<ArtifactMetadata | null> {
    try {
      return JSON.parse(await readFile(this.pathFor(slug, 'metadata.json'), 'utf8')) as ArtifactMetadata
    } catch (error) {
      if (isNotFound(error)) {
        return null
      }
      throw error
    }
  }

  async readForMutation(slug: string) {
    try {
      const metadataJson = await readFile(this.pathFor(slug, 'metadata.json'), 'utf8')
      return {
        metadata: JSON.parse(metadataJson) as ArtifactMetadata,
        revision: metadataRevision(metadataJson)
      }
    } catch (error) {
      if (isNotFound(error)) {
        return null
      }
      throw error
    }
  }

  write(
    slug: string,
    html: string,
    metadata: ArtifactMetadata,
    expectedRevision: string | null
  ): Promise<boolean> {
    return withFileArtifactMutationLock(this.rootDir, slug, async () => {
      if (!(await this.matchesExpectedRevision(slug, expectedRevision))) {
        return false
      }
      const contentRevision = newContentRevision()
      const storedMetadata = { ...metadata, contentRevision }
      await mkdir(this.artifactDir(slug), { recursive: true })
      const contentPath = this.pathFor(slug, artifactContentFileName(storedMetadata))
      await writeFile(contentPath, html, { encoding: 'utf8', flag: 'wx' })
      try {
        await this.writeMetadataFile(slug, storedMetadata)
        await this.syncOwnerIndex(storedMetadata)
        return true
      } catch (error) {
        const published = await this.readMetadata(slug).catch(() => null)
        if (published?.contentRevision === contentRevision) {
          await this.syncOwnerIndex(published)
          return true
        }
        await unlink(contentPath).catch(() => undefined)
        throw error
      }
    })
  }

  writeMetadata(
    slug: string,
    metadata: ArtifactMetadata,
    expectedRevision: string
  ): Promise<boolean> {
    return withFileArtifactMutationLock(this.rootDir, slug, async () => {
      if (!(await this.matchesExpectedRevision(slug, expectedRevision))) {
        return false
      }
      await this.writeMetadataFile(slug, metadata)
      await this.syncOwnerIndex(metadata)
      return true
    })
  }

  async syncOwnerIndex(metadata: ArtifactMetadata): Promise<void> {
    if (!metadata.ownerUserId) return
    const ownerIndexPath = join(
      this.ownerIndexDir(metadata.ownerUserId),
      artifactOwnerIndexFileName(metadata)
    )
    if (metadata.deletedAt) {
      await unlink(ownerIndexPath).catch((error: unknown) => {
        if (!isNotFound(error)) throw error
      })
      return
    }
    await mkdir(this.ownerIndexDir(metadata.ownerUserId), { recursive: true })
    await writeFile(ownerIndexPath, encodeArtifactOwnerSnapshot(metadata), 'utf8')
  }

  private async writeMetadataFile(slug: string, metadata: ArtifactMetadata): Promise<void> {
    await mkdir(this.artifactDir(slug), { recursive: true })
    const metadataPath = this.pathFor(slug, 'metadata.json')
    const temporaryPath = `${metadataPath}.${newContentRevision()}.tmp`
    try {
      await writeFile(temporaryPath, `${JSON.stringify(metadata, null, 2)}\n`, {
        encoding: 'utf8',
        flag: 'wx'
      })
      await rename(temporaryPath, metadataPath)
    } finally {
      await unlink(temporaryPath).catch(() => undefined)
    }
  }

  private async matchesExpectedRevision(
    slug: string,
    expectedRevision: string | null
  ): Promise<boolean> {
    try {
      const current = await readFile(this.pathFor(slug, 'metadata.json'), 'utf8')
      return expectedRevision !== null && metadataRevision(current) === expectedRevision
    } catch (error) {
      if (isNotFound(error)) {
        return expectedRevision === null
      }
      throw error
    }
  }

  private async readOwnerIndexMetadata(
    ownerUserId: string,
    fileName: string,
    slug: string
  ): Promise<ArtifactMetadata | null> {
    try {
      const snapshot = decodeArtifactOwnerSnapshot(
        await readFile(join(this.ownerIndexDir(ownerUserId), fileName), 'utf8')
      )
      if (snapshot?.slug === slug) return snapshot
    } catch (error) {
      if (!isNotFound(error)) throw error
    }
    return this.readMetadata(slug)
  }

  private async matchesFileRevision(
    path: string,
    expectedRevision: string | null
  ): Promise<boolean> {
    try {
      const current = await readFile(path, 'utf8')
      return expectedRevision !== null && metadataRevision(current) === expectedRevision
    } catch (error) {
      if (isNotFound(error)) {
        return expectedRevision === null
      }
      throw error
    }
  }

  private artifactDir(slug: string): string {
    assertArtifactSlug(slug)
    return resolveContainedPath(resolve(this.rootDir, 'artifacts'), slug)
  }

  private pathFor(slug: string, fileName: string): string {
    return resolveContainedPath(this.artifactDir(slug), fileName)
  }

  private ownerIndexDir(ownerUserId: string): string {
    return join(this.rootDir, 'owners', artifactOwnerStorageKey(ownerUserId))
  }

  private createIdempotencyDir(ownerUserId: string): string {
    return join(this.rootDir, 'create-idempotency', artifactOwnerStorageKey(ownerUserId))
  }

  private createIdempotencyPath(ownerUserId: string, keyHash: string): string {
    if (!/^[a-f0-9]{64}$/.test(keyHash)) {
      throw new Error('Artifact idempotency key hash is invalid.')
    }
    return join(this.createIdempotencyDir(ownerUserId), `${keyHash}.json`)
  }
}

function resolveContainedPath(parent: string, child: string): string {
  const path = resolve(parent, child)
  const relativePath = relative(parent, path)
  if (
    !relativePath ||
    relativePath === '..' ||
    relativePath.startsWith(`..${sep}`) ||
    isAbsolute(relativePath)
  ) {
    throw new Error('Artifact storage path is invalid.')
  }
  return path
}

async function writeJsonAtomically(path: string, value: unknown): Promise<void> {
  const temporaryPath = `${path}.${newContentRevision()}.tmp`
  try {
    await writeFile(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, {
      encoding: 'utf8',
      flag: 'wx'
    })
    await rename(temporaryPath, path)
  } finally {
    await unlink(temporaryPath).catch(() => undefined)
  }
}

function metadataRevision(json: string): string {
  return createHash('sha256').update(json).digest('hex')
}

function newContentRevision(): string {
  return randomBytes(16).toString('hex')
}

function isNotFound(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

function comparePositions(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}
