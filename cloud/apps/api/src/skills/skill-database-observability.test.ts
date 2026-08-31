import { describe, expect, it, vi } from 'vitest'
import { createSkillDatabaseMigrationObserver } from './skill-database-observability.js'

describe('skill database migration observability', () => {
  it('logs only a stable event and bounded failure category', () => {
    const error = vi.fn()
    const observer = createSkillDatabaseMigrationObserver({ error })

    observer.failed()

    expect(error).toHaveBeenCalledWith(
      {
        event: 'orca_skill_database_migration_failed',
        errorCategory: 'skill_database_migration_failed'
      },
      'Skill database migration failed'
    )
  })
})
