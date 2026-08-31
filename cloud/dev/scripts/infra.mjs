import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { assertStagingRelayAwake } from './staging-relay-apply-guard.mjs'

const command = process.argv[2]
const environment = readEnvironment(process.argv.slice(3))
const tool = process.env.IAC_TOOL || findTool()

if (!command || !['init', 'plan', 'apply'].includes(command)) {
  exitWithUsage()
}

if (!environment) {
  exitWithUsage('Missing --env staging|production')
}

const terraformDir = join(process.cwd(), 'infra', 'terraform')
const backendConfig = join(terraformDir, 'backend', `${environment}.hcl`)
const varFile = join(terraformDir, 'environments', `${environment}.tfvars`)

if (!existsSync(backendConfig)) {
  throw new Error(`Backend config not found: ${backendConfig}`)
}

if (!existsSync(varFile)) {
  throw new Error(`Variable file not found: ${varFile}`)
}

if (command === 'init') {
  run(['-chdir=infra/terraform', 'init', `-backend-config=backend/${environment}.hcl`])
} else if (command === 'plan') {
  run([
    '-chdir=infra/terraform',
    'plan',
    `-var-file=environments/${environment}.tfvars`,
    `-out=${environment}.tfplan`
  ])
} else {
  // A normal staging apply must not implicitly wake or partially mutate a sleeping data plane.
  if (environment === 'staging') assertStagingRelayAwake()
  run(['-chdir=infra/terraform', 'apply', `${environment}.tfplan`])
}

function readEnvironment(args) {
  const envIndex = args.indexOf('--env')
  if (envIndex >= 0) {
    return args[envIndex + 1]
  }

  return process.env.ORCA_CLOUD_ENV
}

function findTool() {
  for (const candidate of ['tofu', 'terraform']) {
    try {
      execFileSync(candidate, ['version'], { stdio: 'ignore' })
      return candidate
    } catch {
      // Try the next compatible IaC binary.
    }
  }

  throw new Error('Install Terraform or OpenTofu, or set IAC_TOOL.')
}

function run(args) {
  execFileSync(tool, args, { env: terraformEnv(), stdio: 'inherit' })
}

function terraformEnv() {
  if (
    process.env.GOOGLE_APPLICATION_CREDENTIALS ||
    process.env.GOOGLE_CREDENTIALS ||
    process.env.GOOGLE_OAUTH_ACCESS_TOKEN
  ) {
    return process.env
  }

  const token = readGcloudAccessToken()
  if (!token) {
    return process.env
  }

  // Local convenience: Terraform uses ADC, while engineers often only have
  // gcloud CLI auth. CI should use Workload Identity instead.
  return { ...process.env, GOOGLE_OAUTH_ACCESS_TOKEN: token }
}

function readGcloudAccessToken() {
  for (const candidate of gcloudCandidates()) {
    try {
      return execFileSync(candidate, ['auth', 'print-access-token'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore']
      }).trim()
    } catch {
      // Try the next common gcloud location.
    }
  }

  return null
}

function gcloudCandidates() {
  return [
    process.env.GCLOUD_PATH,
    'gcloud',
    join(homedir(), 'Downloads', 'google-cloud-sdk', 'bin', 'gcloud'),
    join(homedir(), 'google-cloud-sdk', 'bin', 'gcloud')
  ].filter(Boolean)
}

function exitWithUsage(message) {
  if (message) {
    console.error(message)
  }

  console.error('Usage: pnpm infra:<init|plan|apply> --env staging|production')
  process.exit(1)
}
