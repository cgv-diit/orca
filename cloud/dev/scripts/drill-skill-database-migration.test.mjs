import assert from 'node:assert/strict'
import test from 'node:test'
import {
  skillMigrationBackupCommands,
  validateSkillMigrationDrillUrl
} from './drill-skill-database-migration.mjs'

test('accepts only the named disposable local databases', () => {
  assert.equal(
    validateSkillMigrationDrillUrl(
      'postgres://tester:secret@127.0.0.1:5432/orca_skills_migration_test',
      'orca_skills_migration_test'
    ),
    'postgres://tester:secret@127.0.0.1:5432/orca_skills_migration_test'
  )
  assert.throws(() =>
    validateSkillMigrationDrillUrl(
      'postgres://tester:secret@database.example/orca_skills_migration_test',
      'orca_skills_migration_test'
    )
  )
  assert.throws(() =>
    validateSkillMigrationDrillUrl(
      'postgres://tester:secret@localhost/orca_skills',
      'orca_skills_migration_test'
    )
  )
})

test('builds owner-neutral dump and restore commands', () => {
  const commands = skillMigrationBackupCommands(
    'postgres://source',
    'postgres://restore',
    '/tmp/skill.dump'
  )

  assert.equal(commands[0].command, 'pg_dump')
  assert.ok(commands[0].args.includes('--format=custom'))
  assert.ok(commands[0].args.includes('--no-owner'))
  assert.equal(commands[1].command, 'pg_restore')
  assert.ok(commands[1].args.includes('--exit-on-error'))
  assert.equal(commands[1].args.at(-1), '/tmp/skill.dump')
})

test('runs version-matched PostgreSQL clients inside the service container', () => {
  const container = 'a'.repeat(64)
  const commands = skillMigrationBackupCommands(
    'postgres://tester:secret@127.0.0.1:55432/source',
    'postgres://tester:secret@127.0.0.1:55432/restore',
    '/tmp/skill.dump',
    container
  )

  assert.deepEqual(commands.map(({ command }) => command), [
    'docker',
    'docker',
    'docker'
  ])
  assert.deepEqual(commands[0].args.slice(0, 3), [
    'exec',
    container,
    'pg_dump'
  ])
  assert.ok(
    commands[0].args.includes(
      'postgres://tester:secret@127.0.0.1:5432/source'
    )
  )
  assert.deepEqual(commands[2].args, [
    'exec',
    container,
    'rm',
    '-f',
    '/tmp/skill.dump'
  ])
})
