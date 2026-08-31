import { describe, expect, it, vi } from 'vitest'
import type { SkillPackageService } from './skill-package-service.js'
import { startSkillPackageRuntime } from './skill-package-runtime.js'

describe('startSkillPackageRuntime', () => {
  it('does not gate route readiness on best-effort reconciliation', async () => {
    const reconciliation = new Promise<number>(() => undefined)
    const service = {
      reconcilePendingObjectDeletions: vi.fn(() => reconciliation)
    } as unknown as SkillPackageService
    const closeDatabase = vi.fn(async () => undefined)

    const runtime = startSkillPackageRuntime({ service, closeDatabase })

    expect(runtime.service).toBe(service)
    expect(service.reconcilePendingObjectDeletions).toHaveBeenCalledOnce()
    await runtime.close()
    expect(closeDatabase).toHaveBeenCalledOnce()
  })
})
