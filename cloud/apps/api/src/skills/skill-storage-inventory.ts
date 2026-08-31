import { Storage } from '@google-cloud/storage'
import { pathToFileURL } from 'node:url'

const PAGE_SIZE = 1000
const MAX_PAGES = 10_000
const DEFAULT_OVERDUE_HOURS = 48

type SkillStorageObject = {
  size: string | number | undefined
  timeCreated: string | undefined
}

export type SkillStorageInventoryEvent = {
  event: 'orca_skill_storage_inventory'
  namespace: 'quarantine' | 'published'
  bytes: number
  objectCount: number
  overdueObjectCount: number
}

export type SkillStoragePageReader = (
  prefix: string,
  pageToken?: string
) => Promise<{ objects: SkillStorageObject[]; nextPageToken?: string }>

function objectSize(value: string | number | undefined): number {
  const size = typeof value === 'number' ? value : Number(value)
  if (!Number.isSafeInteger(size) || size < 0) throw new Error('skill_storage_size_invalid')
  return size
}

async function collectNamespace(input: {
  namespace: SkillStorageInventoryEvent['namespace']
  prefix: string
  overdueBefore: number
  readPage: SkillStoragePageReader
}): Promise<SkillStorageInventoryEvent> {
  let bytes = 0
  let objectCount = 0
  let overdueObjectCount = 0
  let pageToken: string | undefined
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const result = await input.readPage(input.prefix, pageToken)
    for (const object of result.objects) {
      const nextBytes = bytes + objectSize(object.size)
      if (!Number.isSafeInteger(nextBytes)) throw new Error('skill_storage_size_invalid')
      bytes = nextBytes
      objectCount += 1
      if (input.namespace === 'quarantine') {
        const createdAt = Date.parse(object.timeCreated ?? '')
        if (!Number.isFinite(createdAt)) throw new Error('skill_storage_time_invalid')
        if (createdAt <= input.overdueBefore) overdueObjectCount += 1
      }
    }
    if (!result.nextPageToken) {
      return {
        event: 'orca_skill_storage_inventory',
        namespace: input.namespace,
        bytes,
        objectCount,
        overdueObjectCount
      }
    }
    if (result.nextPageToken === pageToken) throw new Error('skill_storage_page_stalled')
    pageToken = result.nextPageToken
  }
  throw new Error('skill_storage_page_limit')
}

export async function collectSkillStorageInventory(input: {
  readPage: SkillStoragePageReader
  now?: number
  overdueHours?: number
}): Promise<SkillStorageInventoryEvent[]> {
  const now = input.now ?? Date.now()
  const overdueHours = input.overdueHours ?? DEFAULT_OVERDUE_HOURS
  if (!Number.isFinite(now) || !Number.isInteger(overdueHours) || overdueHours < 24) {
    throw new Error('skill_storage_monitor_config_invalid')
  }
  const overdueBefore = now - overdueHours * 60 * 60 * 1000
  return Promise.all([
    collectNamespace({
      namespace: 'quarantine',
      prefix: 'uploads/',
      overdueBefore,
      readPage: input.readPage
    }),
    collectNamespace({
      namespace: 'published',
      prefix: 'packages/',
      overdueBefore,
      readPage: input.readPage
    })
  ])
}

function storagePageReader(bucketName: string): SkillStoragePageReader {
  const bucket = new Storage().bucket(bucketName)
  return async (prefix, pageToken) => {
    const [files, nextQuery] = await bucket.getFiles({
      autoPaginate: false,
      maxResults: PAGE_SIZE,
      prefix,
      ...(pageToken ? { pageToken } : {})
    })
    return {
      objects: files.map((file) => ({
        size: file.metadata.size,
        timeCreated: file.metadata.timeCreated
      })),
      ...(nextQuery?.pageToken ? { nextPageToken: nextQuery.pageToken } : {})
    }
  }
}

export async function main(environment = process.env): Promise<void> {
  const bucketName = environment.ORCA_SKILL_PACKAGE_BUCKET
  const overdueHours = Number(
    environment.ORCA_SKILL_STORAGE_OVERDUE_HOURS ?? DEFAULT_OVERDUE_HOURS
  )
  if (!bucketName || !/^[a-z0-9][a-z0-9._-]{1,221}[a-z0-9]$/.test(bucketName)) {
    throw new Error('skill_storage_monitor_config_invalid')
  }
  const events = await collectSkillStorageInventory({
    readPage: storagePageReader(bucketName),
    overdueHours
  })
  for (const event of events) process.stdout.write(`${JSON.stringify(event)}\n`)
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch((error) => {
    const errorCategory =
      error instanceof Error && /^skill_storage_[a-z0-9_]{1,96}$/.test(error.message)
        ? error.message
        : 'skill_storage_inventory_failed'
    process.stderr.write(
      `${JSON.stringify({ event: 'orca_skill_storage_inventory_failed', errorCategory })}\n`
    )
    process.exitCode = 1
  })
}
