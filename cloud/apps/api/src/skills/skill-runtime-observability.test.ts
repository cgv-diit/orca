import { describe, expect, it, vi } from 'vitest'
import { createSkillRuntimeObserver } from './skill-runtime-observability.js'

describe('skill runtime observability', () => {
  it('emits stable bounded readiness fields', () => {
    const info = vi.fn()
    const warn = vi.fn()
    const observer = createSkillRuntimeObserver({ info, warn })

    observer.initializing(2)
    observer.unavailable(2, 'skill_runtime_initialization_failed')
    observer.ready(3)

    expect(info).toHaveBeenCalledWith(
      { event: 'orca_skill_runtime_initializing', attempt: 2 },
      'Skill runtime initialization started'
    )
    expect(warn).toHaveBeenCalledWith(
      {
        event: 'orca_skill_runtime_unavailable',
        attempt: 2,
        errorCategory: 'skill_runtime_initialization_failed'
      },
      'Skill runtime is unavailable'
    )
    expect(info).toHaveBeenCalledWith(
      { event: 'orca_skill_runtime_ready', attempt: 3 },
      'Skill runtime is ready'
    )
  })
})
