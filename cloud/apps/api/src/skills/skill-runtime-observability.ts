export type SkillRuntimeObserver = {
  initializing(attempt: number): void
  ready(attempt: number): void
  unavailable(attempt: number, category: string): void
}

type SkillRuntimeLogger = {
  info(fields: Record<string, string | number>, message: string): void
  warn(fields: Record<string, string | number>, message: string): void
}

export function createSkillRuntimeObserver(logger: SkillRuntimeLogger): SkillRuntimeObserver {
  return {
    initializing(attempt) {
      logger.info(
        { event: 'orca_skill_runtime_initializing', attempt },
        'Skill runtime initialization started'
      )
    },
    ready(attempt) {
      logger.info({ event: 'orca_skill_runtime_ready', attempt }, 'Skill runtime is ready')
    },
    unavailable(attempt, category) {
      logger.warn(
        { event: 'orca_skill_runtime_unavailable', attempt, errorCategory: category },
        'Skill runtime is unavailable'
      )
    }
  }
}
