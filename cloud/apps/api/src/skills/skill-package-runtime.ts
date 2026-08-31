import type { ApiConfig } from '../config.js'
import {
  openSkillDatabase,
  type SkillDatabaseMigrationObserver
} from './skill-database.js'
import { GcsSkillPackageObjectStore } from './skill-package-object-store.js'
import { SkillPackageRepository } from './skill-package-repository.js'
import { SkillPackageService } from './skill-package-service.js'

export type SkillPackageRuntime = {
  service: SkillPackageService
  close(): Promise<void>
}

export type SkillPackageRuntimeFactory = (
  config: ApiConfig,
  migrationObserver?: SkillDatabaseMigrationObserver
) => Promise<SkillPackageRuntime>

export function startSkillPackageRuntime(input: {
  service: SkillPackageService
  closeDatabase: () => Promise<void>
}): SkillPackageRuntime {
  void input.service.reconcilePendingObjectDeletions().catch(() => undefined)
  const reconciliationTimer = setInterval(
    () => void input.service.reconcilePendingObjectDeletions().catch(() => undefined),
    5 * 60_000
  )
  reconciliationTimer.unref()
  return {
    service: input.service,
    close: async () => {
      clearInterval(reconciliationTimer)
      await input.closeDatabase()
    }
  }
}

export const createSkillPackageRuntime: SkillPackageRuntimeFactory = async (
  config,
  migrationObserver
) => {
  if (!config.skillPackageBucket || !config.skillsDatabaseUrl) {
    throw new Error('Skill sharing requires a package bucket and database URL.')
  }

  const database = await openSkillDatabase(config.skillsDatabaseUrl, migrationObserver)
  const service = new SkillPackageService(
    config,
    new SkillPackageRepository(database.pool),
    new GcsSkillPackageObjectStore(config.skillPackageBucket)
  )
  return startSkillPackageRuntime({
    service,
    closeDatabase: () => database.close()
  })
}
