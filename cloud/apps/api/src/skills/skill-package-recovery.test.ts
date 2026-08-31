import { describe, expect, it } from 'vitest'
import { parseSkillPackageRecoveryArguments } from './skill-package-recovery.js'

describe('skill package recovery arguments', () => {
  it('defaults an ordinary recovery to a dry run with an exact old generation', () => {
    expect(
      parseSkillPackageRecoveryArguments([
        '--package-id=package_1',
        '--version-id=version_1',
        '--expected-generation=123'
      ])
    ).toEqual({
      packageId: 'package_1',
      versionId: 'version_1',
      expectedGeneration: '123',
      apply: false,
      exerciseStaging: false
    })
  })

  it('requires apply and the exact confirmation for a staging deletion exercise', () => {
    expect(() =>
      parseSkillPackageRecoveryArguments([
        '--package-id=package_1',
        '--version-id=version_1',
        '--exercise-staging'
      ])
    ).toThrow('staging recovery exercise requires explicit confirmation')
    expect(
      parseSkillPackageRecoveryArguments([
        '--package-id=package_1',
        '--version-id=version_1',
        '--exercise-staging',
        '--apply',
        '--confirmation=DELETE_AND_RESTORE_STAGING_SKILL_OBJECT'
      ])
    ).toMatchObject({ apply: true, exerciseStaging: true })
  })

  it('requires the exact confirmation for an ordinary apply', () => {
    const arguments_ = [
      '--package-id=package_1',
      '--version-id=version_1',
      '--expected-generation=123',
      '--apply'
    ]
    expect(() => parseSkillPackageRecoveryArguments(arguments_)).toThrow(
      'recovery apply requires explicit confirmation'
    )
    expect(
      parseSkillPackageRecoveryArguments([
        ...arguments_,
        '--confirmation=RESTORE_STAGING_SKILL_OBJECT'
      ])
    ).toMatchObject({ apply: true, exerciseStaging: false })
  })

  it.each([
    [
      'unknown option',
      ['--package-id=package_1', '--version-id=version_1', '--wat=true']
    ],
    ['unsafe identity', ['--package-id=../package', '--version-id=version_1']],
    [
      'unsafe generation',
      [
        '--package-id=package_1',
        '--version-id=version_1',
        '--expected-generation=0'
      ]
    ]
  ])('rejects %s', (_label, arguments_) => {
    expect(() => parseSkillPackageRecoveryArguments(arguments_)).toThrow()
  })
})
