import { createHash } from 'node:crypto'
import { mkdir, rmdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const LOCK_POLL_MS = 10
const LOCK_STALE_MS = 120_000
const LOCK_TIMEOUT_MS = 10_000

export async function withFileArtifactMutationLock<T>(
  rootDir: string,
  slug: string,
  operation: () => Promise<T>
): Promise<T> {
  const lockRoot = join(rootDir, '.artifact-locks')
  const lockPath = join(lockRoot, `${createHash('sha256').update(slug).digest('hex')}.lock`)
  await mkdir(lockRoot, { recursive: true })
  const deadline = Date.now() + LOCK_TIMEOUT_MS

  while (!(await tryAcquire(lockPath))) {
    await removeStaleLock(lockPath)
    if (Date.now() >= deadline) {
      throw new Error(`Timed out acquiring artifact mutation lock for ${slug}.`)
    }
    await delay(LOCK_POLL_MS)
  }

  try {
    return await operation()
  } finally {
    await rmdir(lockPath).catch((error: unknown) => {
      if (!isNotFound(error)) {
        throw error
      }
    })
  }
}

async function tryAcquire(lockPath: string): Promise<boolean> {
  try {
    await mkdir(lockPath)
    return true
  } catch (error) {
    if (isAlreadyExists(error)) {
      return false
    }
    throw error
  }
}

async function removeStaleLock(lockPath: string): Promise<void> {
  try {
    const lock = await stat(lockPath)
    if (Date.now() - lock.mtimeMs > LOCK_STALE_MS) {
      await rmdir(lockPath)
    }
  } catch (error) {
    if (!isNotFound(error)) {
      throw error
    }
  }
}

function isAlreadyExists(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'EEXIST'
}

function isNotFound(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}
