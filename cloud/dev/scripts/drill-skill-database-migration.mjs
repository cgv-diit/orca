import { spawn, spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const SOURCE_DATABASE = 'orca_skills_migration_test'
const RESTORE_DATABASE = 'orca_skills_migration_restore'
const PROCESS_TIMEOUT_MS = 30_000
const requireApi = createRequire(
  new URL('../../apps/api/package.json', import.meta.url)
)
const pg = requireApi('pg')

export function validateSkillMigrationDrillUrl(value, database) {
  if (!value) throw new Error(`missing ${database} database URL`)
  const url = new URL(value)
  if (
    !['127.0.0.1', 'localhost'].includes(url.hostname) ||
    url.pathname !== `/${database}`
  ) {
    throw new Error(`skill migration drill must target local ${database}`)
  }
  return value
}

export function skillMigrationBackupCommands(
  sourceUrl,
  restoreUrl,
  archive,
  container
) {
  const clientUrl = (value) => {
    if (!container) return value
    const url = new URL(value)
    url.hostname = '127.0.0.1'
    url.port = '5432'
    return url.href
  }
  const wrap = (command, args) =>
    container
      ? { command: 'docker', args: ['exec', container, command, ...args] }
      : { command, args }
  return [
    wrap('pg_dump', [
      '--format=custom',
      '--no-owner',
      '--no-privileges',
      '--file',
      archive,
      '--dbname',
      clientUrl(sourceUrl)
    ]),
    wrap('pg_restore', [
      '--no-owner',
      '--no-privileges',
      '--exit-on-error',
      '--dbname',
      clientUrl(restoreUrl),
      archive
    ]),
    ...(container ? [wrap('rm', ['-f', archive])] : [])
  ]
}

async function resetSchema(databaseUrl) {
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 1 })
  try {
    await pool.query('DROP SCHEMA public CASCADE')
    await pool.query('CREATE SCHEMA public')
  } finally {
    await pool.end()
  }
}

async function applyFutureMigration(pool) {
  await pool.query('BEGIN')
  try {
    await pool.query(
      'ALTER TABLE skill_packages ADD COLUMN IF NOT EXISTS future_label TEXT'
    )
    await pool.query(`
      CREATE TABLE IF NOT EXISTS skill_future_settings (
        package_id TEXT PRIMARY KEY REFERENCES skill_packages(id),
        value TEXT NOT NULL
      )
    `)
    await pool.query(
      `INSERT INTO skill_schema_migrations (version, applied_at)
       VALUES (6, $1)
       ON CONFLICT (version) DO NOTHING`,
      [Date.now()]
    )
    await pool.query('COMMIT')
  } catch (error) {
    await pool.query('ROLLBACK')
    throw error
  }
}

async function writeFixture(pool, role, suffix) {
  const packageId = `${role}-${suffix}`
  const columns = role === 'new' ? ', future_label' : ''
  const values = role === 'new' ? ', $9' : ''
  const parameters = [
    packageId,
    'migration-drill-tenant',
    'migration-drill-user',
    packageId,
    packageId,
    '',
    'migration-drill-user',
    Date.now(),
    ...(role === 'new' ? ['future-value'] : [])
  ]
  await pool.query(
    `INSERT INTO skill_packages (
       id, owner_tenant_id, owner_user_id, slug, name, description,
       created_by, created_at${columns}
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8${values})`,
    parameters
  )
  if (role === 'new') {
    await pool.query(
      'INSERT INTO skill_future_settings (package_id, value) VALUES ($1, $2)',
      [packageId, 'future-value']
    )
  }
}

async function runChild(role, databaseUrl, suffix) {
  const { applySkillDatabaseMigrations } = await import(
    new URL('../../apps/api/dist/skills/skill-database.js', import.meta.url)
  )
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 2 })
  try {
    await applySkillDatabaseMigrations(pool)
    if (role === 'new') await applyFutureMigration(pool)
    process.send?.({ event: 'ready', role })
    await new Promise((resolve, reject) => {
      process.once('message', (message) =>
        message?.command === 'write'
          ? resolve()
          : reject(new Error('invalid migration drill child command'))
      )
    })
    if (role === 'old') await applySkillDatabaseMigrations(pool)
    await writeFixture(pool, role, suffix)
    process.send?.({ event: 'done', role })
  } finally {
    await pool.end()
  }
}

function startChild(role, databaseUrl, suffix) {
  const child = spawn(
    process.execPath,
    [import.meta.filename, '--child', role, suffix],
    {
      env: { ...process.env, ORCA_SKILL_MIGRATION_CHILD_URL: databaseUrl },
      stdio: ['ignore', 'ignore', 'pipe', 'ipc']
    }
  )
  let stderr = ''
  child.stderr.on('data', (chunk) => {
    stderr = `${stderr}${chunk}`.slice(-4096)
  })
  const exited = new Promise((resolve) => {
    child.once('exit', (code, signal) => resolve({ code, signal }))
  })
  const waitFor = (event) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`skill migration ${role} process timed out`))
        child.kill()
      }, PROCESS_TIMEOUT_MS)
      const onMessage = (message) => {
        if (message?.event !== event) return
        clearTimeout(timer)
        child.off('exit', onExit)
        child.off('message', onMessage)
        resolve()
      }
      const onExit = (code) => {
        clearTimeout(timer)
        child.off('message', onMessage)
        reject(
          new Error(
            `skill migration ${role} process exited (${code}): ${stderr.trim()}`
          )
        )
      }
      child.on('message', onMessage)
      child.once('exit', onExit)
    })
  const waitForExit = async () => {
    const result = await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`skill migration ${role} exit timed out`)),
        PROCESS_TIMEOUT_MS
      )
      exited.then((value) => {
        clearTimeout(timer)
        resolve(value)
      })
    })
    if (result.code !== 0 || result.signal) {
      throw new Error(
        `skill migration ${role} process failed (${result.code ?? result.signal}): ${stderr.trim()}`
      )
    }
  }
  return { child, waitFor, waitForExit }
}

async function runMixedProcesses(databaseUrl, suffix) {
  const oldProcess = startChild('old', databaseUrl, suffix)
  let newProcess
  try {
    await oldProcess.waitFor('ready')
    newProcess = startChild('new', databaseUrl, suffix)
    await newProcess.waitFor('ready')
    const oldDone = oldProcess.waitFor('done')
    const newDone = newProcess.waitFor('done')
    oldProcess.child.send({ command: 'write' })
    newProcess.child.send({ command: 'write' })
    await Promise.all([oldDone, newDone])
    await Promise.all([oldProcess.waitForExit(), newProcess.waitForExit()])
  } finally {
    for (const childProcess of [oldProcess, newProcess]) {
      if (
        childProcess?.child.exitCode === null &&
        childProcess.child.signalCode === null
      ) {
        childProcess.child.kill()
      }
    }
  }
}

async function verifyDatabase(databaseUrl, expectedPackages) {
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 1 })
  try {
    const versions = await pool.query(
      'SELECT version FROM skill_schema_migrations ORDER BY version'
    )
    const packages = await pool.query(
      'SELECT count(*)::integer AS count FROM skill_packages'
    )
    const future = await pool.query(
      `SELECT count(*)::integer AS count
       FROM skill_future_settings
       WHERE value = 'future-value'`
    )
    if (
      versions.rows.map((row) => Number(row.version)).join(',') !== '1,2,3,4,5,6' ||
      packages.rows[0]?.count !== expectedPackages ||
      future.rows[0]?.count !== expectedPackages / 2
    ) {
      throw new Error('skill migration drill verification failed')
    }
  } finally {
    await pool.end()
  }
}

function runBackupCommand(command) {
  const result = spawnSync(command.command, command.args, {
    encoding: 'utf8',
    timeout: 60_000
  })
  if (result.error || result.signal || result.status !== 0) {
    throw new Error(
      `skill migration ${command.command} failed: ${result.error?.message ?? result.stderr.trim()}`
    )
  }
}

export async function runSkillDatabaseMigrationDrill(env = process.env) {
  const sourceUrl = validateSkillMigrationDrillUrl(
    env.ORCA_SKILLS_TEST_POSTGRES_URL,
    SOURCE_DATABASE
  )
  const restoreUrl = validateSkillMigrationDrillUrl(
    env.ORCA_SKILLS_RESTORE_POSTGRES_URL,
    RESTORE_DATABASE
  )
  const container = env.ORCA_SKILLS_POSTGRES_CLIENT_CONTAINER
  if (container && !/^[a-f0-9]{12,64}$/.test(container)) {
    throw new Error('invalid skill migration PostgreSQL client container')
  }
  const directory = mkdtempSync(join(tmpdir(), 'orca-skill-migration-drill-'))
  const archive = container
    ? `/tmp/orca-skill-migration-${process.pid}.dump`
    : join(directory, 'skill-database.dump')
  let backupCleanup
  const failures = []
  try {
    await resetSchema(sourceUrl)
    await resetSchema(restoreUrl)
    await runMixedProcesses(sourceUrl, 'source')
    await verifyDatabase(sourceUrl, 2)
    const commands = skillMigrationBackupCommands(
      sourceUrl,
      restoreUrl,
      archive,
      container
    )
    backupCleanup = commands[2]
    runBackupCommand(commands[0])
    runBackupCommand(commands[1])
    await runMixedProcesses(restoreUrl, 'restored')
    await verifyDatabase(restoreUrl, 4)
  } catch (error) {
    failures.push(error)
  } finally {
    const databaseCleanup = await Promise.allSettled([
      resetSchema(sourceUrl),
      resetSchema(restoreUrl)
    ])
    failures.push(
      ...databaseCleanup
        .filter((result) => result.status === 'rejected')
        .map((result) => result.reason)
    )
    if (backupCleanup) {
      const backupCleanupResult = spawnSync(
        backupCleanup.command,
        backupCleanup.args
      )
      if (backupCleanupResult.status !== 0) {
        failures.push(new Error('skill migration backup cleanup failed'))
      }
    }
    rmSync(directory, { recursive: true, force: true })
  }
  if (failures.length) {
    throw new AggregateError(failures, 'skill database migration drill failed')
  }
  process.stdout.write(
    `${JSON.stringify({ event: 'skill_database_migration_drill_passed', sourcePackages: 2, restoredPackages: 4, schemaVersions: 6 })}\n`
  )
}

const childIndex = process.argv.indexOf('--child')
if (childIndex >= 0) {
  const role = process.argv[childIndex + 1]
  const suffix = process.argv[childIndex + 2]
  const childUrl = process.env.ORCA_SKILL_MIGRATION_CHILD_URL
  const childDatabase = childUrl ? new URL(childUrl).pathname.slice(1) : ''
  if (
    !['old', 'new'].includes(role) ||
    !['source', 'restored'].includes(suffix) ||
    ![SOURCE_DATABASE, RESTORE_DATABASE].includes(childDatabase)
  ) {
    throw new Error('invalid skill migration drill child configuration')
  }
  runChild(
    role,
    validateSkillMigrationDrillUrl(childUrl, childDatabase),
    suffix
  ).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  })
} else if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  runSkillDatabaseMigrationDrill().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  })
}
