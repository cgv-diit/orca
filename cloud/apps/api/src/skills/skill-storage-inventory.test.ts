import { describe, expect, it, vi } from 'vitest'
import {
  collectSkillStorageInventory,
  type SkillStoragePageReader
} from './skill-storage-inventory.js'

describe('skill storage inventory', () => {
  it('emits only aggregate quarantine and published measurements', async () => {
    const readPage: SkillStoragePageReader = vi.fn(async (prefix, pageToken) => {
      if (prefix === 'uploads/' && !pageToken) {
        return {
          objects: [
            { size: '12', timeCreated: '2026-08-09T00:00:00Z' },
            { size: 8, timeCreated: '2026-08-12T00:00:00Z' }
          ],
          nextPageToken: 'next'
        }
      }
      if (prefix === 'uploads/') {
        return { objects: [{ size: '5', timeCreated: '2026-08-08T00:00:00Z' }] }
      }
      return { objects: [{ size: '30', timeCreated: '2026-08-01T00:00:00Z' }] }
    })

    const events = await collectSkillStorageInventory({
      readPage,
      now: Date.parse('2026-08-12T12:00:00Z'),
      overdueHours: 48
    })

    expect(events).toEqual([
      {
        event: 'orca_skill_storage_inventory',
        namespace: 'quarantine',
        bytes: 25,
        objectCount: 3,
        overdueObjectCount: 2
      },
      {
        event: 'orca_skill_storage_inventory',
        namespace: 'published',
        bytes: 30,
        objectCount: 1,
        overdueObjectCount: 0
      }
    ])
    expect(readPage).toHaveBeenCalledTimes(3)
    expect(JSON.stringify(events)).not.toContain('uploads/')
    expect(JSON.stringify(events)).not.toContain('packages/')
  })

  it('rejects unsafe sizes and stalled pagination', async () => {
    await expect(
      collectSkillStorageInventory({
        readPage: async () => ({ objects: [{ size: '-1', timeCreated: undefined }] })
      })
    ).rejects.toThrow('skill_storage_size_invalid')

    await expect(
      collectSkillStorageInventory({
        readPage: async () => ({ objects: [], nextPageToken: 'same' })
      })
    ).rejects.toThrow('skill_storage_page_stalled')
  })

  it('rejects unsafe aggregate sizes and quarantine timestamps', async () => {
    await expect(
      collectSkillStorageInventory({
        readPage: async (prefix) => ({
          objects:
            prefix === 'uploads/'
              ? [
                  { size: Number.MAX_SAFE_INTEGER, timeCreated: '2026-08-09T00:00:00Z' },
                  { size: 1, timeCreated: '2026-08-09T00:00:00Z' }
                ]
              : []
        })
      })
    ).rejects.toThrow('skill_storage_size_invalid')

    await expect(
      collectSkillStorageInventory({
        readPage: async (prefix) => ({
          objects: prefix === 'uploads/' ? [{ size: 1, timeCreated: 'invalid' }] : []
        })
      })
    ).rejects.toThrow('skill_storage_time_invalid')
  })
})
