import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { openDatabase } from './database.js'

describe('SQLite transaction isolation', () => {
  it('releases its queue when another connection blocks BEGIN', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'orca-cloud-sqlite-transaction-'))
    const first = await openDatabase({ dataDir })
    const second = await openDatabase({ dataDir })
    let releaseLock = (): void => undefined
    let confirmLock = (): void => undefined
    const lockHeld = new Promise<void>((resolve) => {
      confirmLock = resolve
    })
    const holdLock = new Promise<void>((resolve) => {
      releaseLock = resolve
    })

    try {
      const holdingTransaction = first.transaction(async (transaction) => {
        await transaction.query(
          `INSERT INTO authorize_rate_windows
           (scope_hash, window_started_at, request_count) VALUES (?, ?, ?)`,
          ['holding-connection', 1, 1]
        )
        confirmLock()
        await holdLock
      })
      await lockHeld

      await expect(second.transaction(async () => undefined)).rejects.toThrow('database is locked')
      await expect(second.query('SELECT 1 AS healthy')).resolves.toEqual([{ healthy: 1 }])

      releaseLock()
      await holdingTransaction
    } finally {
      releaseLock()
      await Promise.all([first.close(), second.close()])
      await rm(dataDir, { recursive: true, force: true })
    }
  })
})
