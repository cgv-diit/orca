import { spawn } from 'node:child_process'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { requestGitHubSmokeTokens } from './github-smoke-token.mjs'

export async function runOrcaSkillDesktopSmoke(argv, overrides = {}) {
  const config = parseArguments(argv)
  const requestTokens = overrides.requestTokens ?? requestGitHubSmokeTokens
  const spawnProcess = overrides.spawnProcess ?? spawn
  const tokens = await requestTokens(config.authOrigin)
  const environment = Object.fromEntries(
    Object.entries(overrides.environment ?? process.env).filter(
      ([name]) => !name.startsWith('ACTIONS_ID_TOKEN_')
    )
  )
  const child = spawnProcess(
    'pnpm',
    [
      'run',
      'test:e2e',
      '--',
      'tests/e2e/staging-skill-sharing.spec.ts',
      '--workers=1'
    ],
    {
      cwd: config.orcaDirectory,
      env: {
        ...environment,
        ORCA_CLOUD_AUTH_TOKEN: tokens.owner.accessToken,
        ORCA_E2E_SKILL_STAGING: '1',
        SKIP_BUILD: '1'
      },
      stdio: 'inherit'
    }
  )
  await new Promise((resolveRun, rejectRun) => {
    child.once('error', rejectRun)
    child.once('exit', (code, signal) => {
      if (code === 0) {
        resolveRun()
        return
      }
      rejectRun(new Error(`Orca skill desktop smoke failed (${signal ?? code ?? 'unknown'}).`))
    })
  })
}

function parseArguments(argv) {
  const values = new Map()
  for (let index = 0; index < argv.length; index += 2) {
    const name = argv[index]
    const value = argv[index + 1]
    if (!name?.startsWith('--') || !value || value.startsWith('--')) {
      throw new Error('Expected --orca-directory and --auth-origin values.')
    }
    values.set(name.slice(2), value)
  }
  if (values.size !== 2 || !values.has('orca-directory') || !values.has('auth-origin')) {
    throw new Error('Expected only --orca-directory and --auth-origin.')
  }
  const authOrigin = new URL(values.get('auth-origin'))
  if (authOrigin.protocol !== 'https:' || authOrigin.pathname !== '/' || authOrigin.search || authOrigin.hash) {
    throw new Error('Auth origin must be canonical HTTPS.')
  }
  return {
    authOrigin: authOrigin.origin,
    orcaDirectory: resolve(values.get('orca-directory'))
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  runOrcaSkillDesktopSmoke(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  })
}
