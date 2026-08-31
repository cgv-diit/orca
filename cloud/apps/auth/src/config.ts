import { z } from 'zod'

const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(8787),
  // Base URL the outside world (system browser, desktop app) uses to reach
  // this server. Also the JWT issuer.
  ORCA_CLOUD_PUBLIC_URL: z.string().url().optional(),
  ORCA_CLOUD_DATA_DIR: z.string().default('./data'),
  // Postgres connection string; when unset, embedded SQLite under
  // ORCA_CLOUD_DATA_DIR is used (local dev, tests, single-node self-host).
  DATABASE_URL: z.string().optional(),
  // Public desktop client identifier. Must match ORCA_CLOUD_CLIENT_ID in the
  // desktop app's environment.
  ORCA_CLOUD_DESKTOP_CLIENT_ID: z.string().default('orca-desktop'),
  ORCA_CLOUD_SHARE_CLIENT_ID: z.string().default('orca-share'),
  ORCA_CLOUD_SHARE_REDIRECT_URIS: z.string().default(''),
  ORCA_CLOUD_ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().default(600),
  ORCA_CLOUD_REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().positive().default(30),
  ORCA_CLOUD_GITHUB_SMOKE_REPOSITORY: z.string().optional(),
  ORCA_CLOUD_GITHUB_SMOKE_REPOSITORY_ID: z.string().optional(),
  ORCA_CLOUD_GITHUB_SMOKE_OWNER_ID: z.string().optional(),
  ORCA_CLOUD_GITHUB_SMOKE_WORKFLOW_REF: z.string().optional(),
  ORCA_CLOUD_GITHUB_SMOKE_REF: z.string().optional(),
  ORCA_CLOUD_GITHUB_SMOKE_ENVIRONMENT: z.string().optional(),
  ORCA_CLOUD_GITHUB_SMOKE_EVENT_NAME: z.string().optional(),
  // PEM-encoded PKCS8 ES256 private key. Optional in development: a key is
  // generated and persisted under the data dir instead.
  ORCA_CLOUD_SIGNING_KEY_PEM: z.string().optional(),
  ORCA_CLOUD_IDP: z.enum(['dev', 'propelauth']).optional(),
  PROPELAUTH_AUTH_URL: z.string().url().optional(),
  PROPELAUTH_API_KEY: z.string().optional(),
  PROPELAUTH_CLIENT_ID: z.string().optional(),
  PROPELAUTH_CLIENT_SECRET: z.string().optional()
})

export type OrcaCloudConfig = {
  port: number
  publicUrl: string
  issuer: string
  dataDir: string
  databaseUrl: string | undefined
  desktopClientId: string
  shareClientId: string
  shareRedirectUris: readonly string[]
  accessTokenTtlSeconds: number
  refreshTokenTtlMs: number
  githubSmokeIdentity?: {
        repository: string
        repositoryId: string
        ownerId: string
        workflowRef: string
        ref: string
        environment: string
        eventName: string
      }
  signingKeyPem: string | undefined
  idp:
    | { kind: 'dev' }
    | {
        kind: 'propelauth'
        authUrl: string
        apiKey: string
        clientId: string
        clientSecret: string
      }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): OrcaCloudConfig {
  const parsed = envSchema.parse(env)
  const publicUrl = (parsed.ORCA_CLOUD_PUBLIC_URL ?? `http://127.0.0.1:${parsed.PORT}`).replace(
    /\/$/,
    ''
  )
  const host = new URL(publicUrl).hostname
  const loopback = host === '127.0.0.1' || host === 'localhost' || host === '[::1]' || host === '::1'

  // PropelAuth is selected implicitly when its values are present, so a
  // half-configured environment fails loudly instead of silently using dev.
  const wantsPropelAuth =
    parsed.ORCA_CLOUD_IDP === 'propelauth' ||
    (parsed.ORCA_CLOUD_IDP === undefined && Boolean(parsed.PROPELAUTH_AUTH_URL))

  let idp: OrcaCloudConfig['idp']
  if (wantsPropelAuth) {
    const { PROPELAUTH_AUTH_URL, PROPELAUTH_API_KEY, PROPELAUTH_CLIENT_ID, PROPELAUTH_CLIENT_SECRET } =
      parsed
    if (
      !PROPELAUTH_AUTH_URL ||
      !PROPELAUTH_API_KEY ||
      !PROPELAUTH_CLIENT_ID ||
      !PROPELAUTH_CLIENT_SECRET
    ) {
      throw new Error(
        'PropelAuth IdP selected but PROPELAUTH_AUTH_URL, PROPELAUTH_API_KEY, PROPELAUTH_CLIENT_ID, and PROPELAUTH_CLIENT_SECRET are not all set'
      )
    }
    idp = {
      kind: 'propelauth',
      authUrl: PROPELAUTH_AUTH_URL.replace(/\/$/, ''),
      apiKey: PROPELAUTH_API_KEY,
      clientId: PROPELAUTH_CLIENT_ID,
      clientSecret: PROPELAUTH_CLIENT_SECRET
    }
  } else {
    // The dev IdP lets anyone assert any identity, so it refuses to bind to a
    // non-loopback public URL unless explicitly forced (e.g. a private
    // staging box behind a VPN).
    if (!loopback && env.ORCA_CLOUD_ALLOW_DEV_IDP !== '1') {
      throw new Error(
        `Refusing to run the dev identity provider on non-loopback ORCA_CLOUD_PUBLIC_URL (${publicUrl}). Configure PropelAuth or set ORCA_CLOUD_ALLOW_DEV_IDP=1 if you really mean it.`
      )
    }
    idp = { kind: 'dev' }
  }

  // A non-loopback public URL means the service is externally reachable, i.e.
  // deployed. Without an explicit signing key it would silently fall back to a
  // key generated/persisted in the data dir — non-portable across instances,
  // and catastrophic if a dev key ever shipped in an image. Fail closed.
  if (!loopback && !parsed.ORCA_CLOUD_SIGNING_KEY_PEM) {
    throw new Error(
      `Refusing to start on non-loopback ORCA_CLOUD_PUBLIC_URL (${publicUrl}) without ORCA_CLOUD_SIGNING_KEY_PEM. Provide the ES256 signing key (Secret Manager in the Terraform deploy).`
    )
  }

  const githubSmokeIdentity = parseGitHubSmokeIdentity(parsed, publicUrl, loopback)
  return {
    port: parsed.PORT,
    publicUrl,
    issuer: publicUrl,
    dataDir: parsed.ORCA_CLOUD_DATA_DIR,
    databaseUrl: parsed.DATABASE_URL,
    desktopClientId: parsed.ORCA_CLOUD_DESKTOP_CLIENT_ID,
    shareClientId: parsed.ORCA_CLOUD_SHARE_CLIENT_ID,
    shareRedirectUris: parseShareRedirectUris(parsed.ORCA_CLOUD_SHARE_REDIRECT_URIS),
    accessTokenTtlSeconds: parsed.ORCA_CLOUD_ACCESS_TOKEN_TTL_SECONDS,
    refreshTokenTtlMs: parsed.ORCA_CLOUD_REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000,
    ...(githubSmokeIdentity ? { githubSmokeIdentity } : {}),
    signingKeyPem: parsed.ORCA_CLOUD_SIGNING_KEY_PEM,
    idp
  }
}

function parseGitHubSmokeIdentity(
  parsed: z.infer<typeof envSchema>,
  publicUrl: string,
  loopback: boolean
): OrcaCloudConfig['githubSmokeIdentity'] {
  const values = {
    repository: parsed.ORCA_CLOUD_GITHUB_SMOKE_REPOSITORY,
    repositoryId: parsed.ORCA_CLOUD_GITHUB_SMOKE_REPOSITORY_ID,
    ownerId: parsed.ORCA_CLOUD_GITHUB_SMOKE_OWNER_ID,
    workflowRef: parsed.ORCA_CLOUD_GITHUB_SMOKE_WORKFLOW_REF,
    ref: parsed.ORCA_CLOUD_GITHUB_SMOKE_REF,
    environment: parsed.ORCA_CLOUD_GITHUB_SMOKE_ENVIRONMENT,
    eventName: parsed.ORCA_CLOUD_GITHUB_SMOKE_EVENT_NAME
  }
  if (Object.values(values).every((value) => value === undefined)) return undefined
  if (Object.values(values).some((value) => value === undefined)) {
    throw new Error('GitHub smoke identity configuration must be complete')
  }
  const smokeEnvironment = values.environment
  const expectedPublicUrl =
    smokeEnvironment === 'staging'
      ? 'https://auth-staging.onorca.dev'
      : smokeEnvironment === 'production'
        ? 'https://login.onorca.dev'
        : undefined
  if (
    !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(values.repository!) ||
    !/^\d+$/.test(values.repositoryId!) ||
    !/^\d+$/.test(values.ownerId!) ||
    values.ref !== 'refs/heads/main' ||
    values.workflowRef !==
      `${values.repository}/.github/workflows/cloud-deploy-${smokeEnvironment}.yml@${values.ref}` ||
    expectedPublicUrl === undefined ||
    values.eventName !== 'workflow_dispatch' ||
    (!loopback && publicUrl !== expectedPublicUrl)
  ) {
    throw new Error('GitHub smoke identity configuration is unsafe')
  }
  return values as NonNullable<OrcaCloudConfig['githubSmokeIdentity']>
}

function parseShareRedirectUris(value: string): string[] {
  return value
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const url = new URL(entry)
      const loopback = ['127.0.0.1', 'localhost', '[::1]', '::1'].includes(url.hostname)
      if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) || url.hash) {
        throw new Error(`Invalid Orca Share redirect URI: ${entry}`)
      }
      return url.toString()
    })
}
