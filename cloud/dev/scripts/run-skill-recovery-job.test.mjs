import assert from 'node:assert/strict'
import test from 'node:test'
import { runSkillRecoveryJob } from './run-skill-recovery-job.mjs'

const base = [
  '--project',
  'onorca-cloud-staging',
  '--region',
  'us-central1',
  '--job',
  'orca-skill-recovery-staging-smoke',
  '--image',
  `us-central1-docker.pkg.dev/onorca-cloud-staging/orca-cloud/api@sha256:${'a'.repeat(64)}`,
  '--service-account',
  'orca-cloud-staging-api@onorca-cloud-staging.iam.gserviceaccount.com',
  '--cloudsql-instance',
  'onorca-cloud-staging:us-central1:orca-cloud-staging-auth-db',
  '--database-secret',
  'orca-cloud-skills-database-url',
  '--bucket',
  'onorca-cloud-staging-skill-packages',
  '--package-id',
  'package_1',
  '--version-id',
  'version_1'
]

test('runs the confirmed staging exercise as one ephemeral least-privilege job', () => {
  const commands = []
  runSkillRecoveryJob(
    [
      ...base,
      '--mode',
      'apply',
      '--exercise-staging',
      'true',
      '--confirmation',
      'DELETE_AND_RESTORE_STAGING_SKILL_OBJECT'
    ],
    { command: (args) => commands.push(args) }
  )

  assert.equal(commands.length, 3)
  assert.deepEqual(
    commands.map((args) => args.slice(0, 3)),
    [
      ['run', 'jobs', 'deploy'],
      ['run', 'jobs', 'execute'],
      ['run', 'jobs', 'delete']
    ]
  )
  const deploy = commands[0]
  assert.ok(deploy.includes('--max-retries=0'))
  assert.ok(deploy.includes('--tasks=1'))
  assert.match(
    deploy[deploy.indexOf('--args') + 1],
    /--exercise-staging,--confirmation=DELETE_AND_RESTORE_STAGING_SKILL_OBJECT/
  )
})

test('requires an expected generation and typed confirmation for mutations', () => {
  assert.throws(() =>
    runSkillRecoveryJob([
      ...base,
      '--mode',
      'apply',
      '--exercise-staging',
      'false'
    ])
  )
  assert.throws(() =>
    runSkillRecoveryJob([
      ...base,
      '--mode',
      'apply',
      '--exercise-staging',
      'true',
      '--confirmation',
      'wrong'
    ])
  )
})

test('deletes the ephemeral job after an execution failure', () => {
  const commands = []
  assert.throws(() =>
    runSkillRecoveryJob(
      [
        ...base,
        '--mode',
        'dry-run',
        '--exercise-staging',
        'false',
        '--expected-generation',
        '123'
      ],
      {
        command: (args) => {
          commands.push(args)
          if (args[2] === 'execute') throw new Error('execution failed')
        }
      }
    )
  )
  assert.equal(commands.at(-1)?.[2], 'delete')
})

test('retries an apply once so an interrupted database repoint can resume', () => {
  const commands = []
  let executions = 0
  runSkillRecoveryJob(
    [
      ...base,
      '--mode',
      'apply',
      '--exercise-staging',
      'false',
      '--expected-generation',
      '123',
      '--confirmation',
      'RESTORE_STAGING_SKILL_OBJECT'
    ],
    {
      command: (args) => {
        commands.push(args)
        if (args[2] === 'execute' && executions++ === 0) {
          throw new Error('execution result unavailable')
        }
      }
    }
  )

  assert.equal(commands.filter((args) => args[2] === 'execute').length, 2)
  assert.equal(commands.at(-1)?.[2], 'delete')
  assert.match(
    commands[0][commands[0].indexOf('--args') + 1],
    /--confirmation=RESTORE_STAGING_SKILL_OBJECT/
  )
})

test('deletes the ephemeral job when both apply attempts fail', () => {
  const commands = []
  assert.throws(() =>
    runSkillRecoveryJob(
      [
        ...base,
        '--mode',
        'apply',
        '--exercise-staging',
        'false',
        '--expected-generation',
        '123',
        '--confirmation',
        'RESTORE_STAGING_SKILL_OBJECT'
      ],
      {
        command: (args) => {
          commands.push(args)
          if (args[2] === 'execute') throw new Error('execution failed')
        }
      }
    )
  )

  assert.equal(commands.filter((args) => args[2] === 'execute').length, 2)
  assert.equal(commands.at(-1)?.[2], 'delete')
})
