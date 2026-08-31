import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { ArtifactMetadata } from './artifact-metadata.js'
import { FileArtifactStore } from './file-artifact-store.js'
import {
  artifactOwnerIndexFileName,
  artifactOwnerStorageKey,
  encodeArtifactOwnerSnapshot
} from './artifact-owner-index.js'
import { ArtifactStoreCursorError } from './artifact-store.js'

const temporaryDirectories: string[] = []

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) => rm(directory, { force: true, recursive: true }))
  )
})

describe('FileArtifactStore', () => {
  it('serializes stale writes across store instances and keeps content paired', async () => {
    const rootDir = await storageDir()
    const firstStore = new FileArtifactStore(rootDir)
    const secondStore = new FileArtifactStore(rootDir)
    const initial = metadata('active')
    await expect(firstStore.write('active', '<h1>Initial</h1>', initial, null)).resolves.toBe(true)
    const current = await firstStore.readForMutation('active')

    const results = await Promise.all([
      firstStore.write('active', '<h1>First</h1>', { ...initial, title: 'First' }, current!.revision),
      secondStore.write(
        'active',
        '<h1>Second</h1>',
        { ...initial, title: 'Second' },
        current!.revision
      )
    ])

    expect(results.filter(Boolean)).toHaveLength(1)
    const stored = await firstStore.read('active')
    expect(stored?.html).toBe(
      stored?.metadata.title === 'First' ? '<h1>First</h1>' : '<h1>Second</h1>'
    )
  })

  it('ignores unreferenced staged content and reads legacy artifact files', async () => {
    const rootDir = await storageDir()
    const store = new FileArtifactStore(rootDir)
    await store.write('active', '<h1>Current</h1>', metadata('active'), null)
    await writeFile(
      join(rootDir, 'artifacts', 'active', `artifact-${'f'.repeat(32)}.html`),
      '<h1>Uncommitted</h1>',
      'utf8'
    )
    await expect(store.read('active')).resolves.toMatchObject({ html: '<h1>Current</h1>' })

    const legacyDir = join(rootDir, 'artifacts', 'legacy')
    await mkdir(legacyDir, { recursive: true })
    await writeFile(join(legacyDir, 'metadata.json'), JSON.stringify(metadata('legacy')), 'utf8')
    await writeFile(join(legacyDir, 'artifact.html'), '<h1>Legacy</h1>', 'utf8')
    await expect(store.read('legacy')).resolves.toEqual({
      metadata: JSON.parse(await readFile(join(legacyDir, 'metadata.json'), 'utf8')),
      html: '<h1>Legacy</h1>'
    })
  })

  it('rejects traversal slugs before reading outside artifact storage', async () => {
    const rootDir = await storageDir()
    const store = new FileArtifactStore(rootDir)
    const outsideDir = join(rootDir, 'outside')
    await mkdir(outsideDir, { recursive: true })
    await writeFile(join(outsideDir, 'metadata.json'), JSON.stringify(metadata('outside')), 'utf8')
    await writeFile(join(outsideDir, 'artifact.html'), '<h1>Outside</h1>', 'utf8')

    await expect(store.read('../outside')).rejects.toThrow('Artifact slug is invalid.')
    await expect(store.readMetadata('..\\outside')).rejects.toThrow('Artifact slug is invalid.')
  })

  it('paginates owner artifacts without gaps and binds cursors to the owner', async () => {
    const rootDir = await storageDir()
    const store = new FileArtifactStore(rootDir)
    for (let index = 0; index < 120; index += 1) {
      const createdAt = new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString()
      await store.write(`artifact-${index}`, '<h1>Artifact</h1>', metadata(`artifact-${index}`, createdAt), null)
    }

    const first = await store.listMetadata('usr_test')
    const second = await store.listMetadata('usr_test', first.nextCursor)
    const third = await store.listMetadata('usr_test', second.nextCursor)
    const slugs = [...first.metadata, ...second.metadata, ...third.metadata].map((entry) => entry.slug)

    expect(first.metadata).toHaveLength(50)
    expect(second.metadata).toHaveLength(50)
    expect(third.metadata).toHaveLength(20)
    expect(third.nextCursor).toBeUndefined()
    expect(new Set(slugs).size).toBe(120)
    await expect(store.listMetadata('usr_other', first.nextCursor)).rejects.toBeInstanceOf(
      ArtifactStoreCursorError
    )
  })

  it('falls back to artifact metadata for legacy empty owner markers', async () => {
    const rootDir = await storageDir()
    const store = new FileArtifactStore(rootDir)
    const legacy = metadata('legacy-index')
    await store.write('legacy-index', '<h1>Legacy</h1>', legacy, null)
    const marker = join(
      rootDir,
      'owners',
      artifactOwnerStorageKey('usr_test'),
      artifactOwnerIndexFileName(legacy)
    )
    await writeFile(marker, '', 'utf8')

    await expect(store.listMetadata('usr_test')).resolves.toMatchObject({
      metadata: [expect.objectContaining({ slug: 'legacy-index' })]
    })
  })

  it('advances after a strict 250-entry stale-marker scan budget', async () => {
    const rootDir = await storageDir()
    const store = new FileArtifactStore(rootDir)
    const ownerDir = join(rootDir, 'owners', artifactOwnerStorageKey('usr_test'))
    await mkdir(ownerDir, { recursive: true })
    const stale = Array.from({ length: 250 }, (_, index) => ({
      ...metadata(`stale-${index}`, new Date(Date.UTC(2026, 7, 8, 0, index)).toISOString()),
      deletedAt: '2026-08-09T00:00:00.000Z'
    }))
    const live = metadata('live', '2026-08-07T00:00:00.000Z')
    await Promise.all(
      [...stale, live].map((entry) =>
        writeFile(
          join(ownerDir, artifactOwnerIndexFileName(entry)),
          encodeArtifactOwnerSnapshot(entry),
          'utf8'
        )
      )
    )

    const first = await store.listMetadata('usr_test')
    const second = await store.listMetadata('usr_test', first.nextCursor)

    expect(first.metadata).toEqual([])
    expect(first.nextCursor).toBeTypeOf('string')
    expect(second.metadata.map((entry) => entry.slug)).toEqual(['live'])
  })

  it('counts malformed markers toward the scan budget', async () => {
    const rootDir = await storageDir()
    const store = new FileArtifactStore(rootDir)
    const ownerDir = join(rootDir, 'owners', artifactOwnerStorageKey('usr_test'))
    await mkdir(ownerDir, { recursive: true })
    await Promise.all(
      Array.from({ length: 250 }, (_, index) =>
        writeFile(join(ownerDir, `${String(index).padStart(3, '0')} malformed`), '', 'utf8')
      )
    )
    const live = metadata('live', '2026-08-07T00:00:00.000Z')
    await writeFile(
      join(ownerDir, artifactOwnerIndexFileName(live)),
      encodeArtifactOwnerSnapshot(live),
      'utf8'
    )

    const first = await store.listMetadata('usr_test')
    const second = await store.listMetadata('usr_test', first.nextCursor)

    expect(first.metadata).toEqual([])
    expect(first.nextCursor).toBeTypeOf('string')
    expect(second.metadata.map((entry) => entry.slug)).toEqual(['live'])
  })
})

async function storageDir(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'orca-cloud-file-artifacts-'))
  temporaryDirectories.push(directory)
  return directory
}

function metadata(slug: string, createdAt = '2026-08-07T00:00:00.000Z'): ArtifactMetadata {
  return {
    version: 1,
    slug,
    title: null,
    originalFileName: `${slug}.html`,
    sourceContentType: 'text/html',
    renderedContentType: 'text/html',
    createdAt,
    updatedAt: createdAt,
    expiresAt: '2099-09-06T00:00:00.000Z',
    byteSize: 1,
    ownerUserId: 'usr_test',
    ownerProfileId: 'prof_test',
    editTokenHash: 'hash',
    deletedAt: null
  }
}
