import type { SkillDatabaseMigrationObserver } from './skill-database.js'

type SkillDatabaseLogger = {
  error(fields: Record<string, string>, message: string): void
}

export function createSkillDatabaseMigrationObserver(
  logger: SkillDatabaseLogger
): SkillDatabaseMigrationObserver {
  return {
    failed() {
      logger.error(
        {
          event: 'orca_skill_database_migration_failed',
          errorCategory: 'skill_database_migration_failed'
        },
        'Skill database migration failed'
      )
    }
  }
}
