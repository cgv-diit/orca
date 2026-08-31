export type RuntimeEnvironment = 'local' | 'staging' | 'production'

export type ApiConfig = {
  readonly authBaseUrl: string
  readonly artifactBucket: string | null
  readonly artifactMaxBytes: number
  readonly artifactStorageDir: string
  readonly artifactTtlHours: number
  readonly corsOrigins: readonly string[]
  readonly environment: RuntimeEnvironment
  readonly logLevel: string
  readonly port: number
  readonly shareBaseUrl: string
  readonly shareClientId: string
  readonly shareHostAliases: readonly string[]
  readonly skillPackageBucket: string | null
  readonly skillPackageDownloadTtlSeconds: number
  readonly skillPackageDownloadEnabled: boolean
  readonly skillPackageFinalizeConcurrency: number
  readonly skillPackageMaxCompressedBytes: number
  readonly skillPackageMaxPackagesPerTenant: number
  readonly skillPackageMaxPendingUploadsPerUser: number
  readonly skillPackageMaxStoredBytesPerTenant: number
  readonly skillPackageUploadTtlSeconds: number
  readonly skillPackageUploadEnabled: boolean
  readonly skillRemoteInstallEnabled: boolean
  readonly skillSharingEnabled: boolean
  readonly skillsDatabaseUrl: string | null
  readonly usercontentBaseUrl: string
}

const DEFAULT_ARTIFACT_MAX_BYTES = 10 * 1024 * 1024
const DEFAULT_ARTIFACT_TTL_HOURS = 30 * 24
const DEFAULT_PORT = 8080

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  const environment = parseEnvironment(env.ORCA_ENV)
  const port = parsePositiveInt(env.PORT, DEFAULT_PORT)
  const shareBaseUrl = env.ORCA_SHARE_BASE_URL ?? `http://localhost:${port}`
  const usercontentBaseUrl = env.ORCA_USERCONTENT_BASE_URL ?? shareBaseUrl

  return {
    authBaseUrl: trimTrailingSlash(env.ORCA_CLOUD_AUTH_BASE_URL ?? 'http://127.0.0.1:8787'),
    artifactBucket: env.ORCA_ARTIFACT_BUCKET ?? null,
    artifactMaxBytes: parsePositiveInt(env.ORCA_ARTIFACT_MAX_BYTES, DEFAULT_ARTIFACT_MAX_BYTES),
    artifactStorageDir: env.ORCA_ARTIFACT_STORAGE_DIR ?? '.local/storage/default',
    artifactTtlHours: parsePositiveInt(env.ORCA_ARTIFACT_TTL_HOURS, DEFAULT_ARTIFACT_TTL_HOURS),
    corsOrigins: parseCsv(env.ORCA_CORS_ORIGINS),
    environment,
    logLevel: env.ORCA_LOG_LEVEL ?? 'info',
    port,
    shareBaseUrl,
    shareClientId: env.ORCA_CLOUD_SHARE_CLIENT_ID ?? 'orca-share',
    shareHostAliases: parseCsv(env.ORCA_SHARE_HOST_ALIASES),
    skillPackageBucket: env.ORCA_SKILL_PACKAGE_BUCKET ?? null,
    skillPackageDownloadTtlSeconds: parsePositiveInt(
      env.ORCA_SKILL_PACKAGE_DOWNLOAD_TTL_SECONDS,
      300
    ),
    skillPackageDownloadEnabled: parseBoolean(env.ORCA_SKILL_PACKAGE_DOWNLOAD_ENABLED),
    skillPackageFinalizeConcurrency: parsePositiveInt(
      env.ORCA_SKILL_PACKAGE_FINALIZE_CONCURRENCY,
      2
    ),
    skillPackageMaxCompressedBytes: parsePositiveInt(
      env.ORCA_SKILL_PACKAGE_MAX_COMPRESSED_BYTES,
      40 * 1024 * 1024
    ),
    skillPackageMaxPackagesPerTenant: parsePositiveInt(
      env.ORCA_SKILL_PACKAGE_MAX_PACKAGES_PER_TENANT,
      1_000
    ),
    skillPackageMaxPendingUploadsPerUser: parsePositiveInt(
      env.ORCA_SKILL_PACKAGE_MAX_PENDING_UPLOADS_PER_USER,
      4
    ),
    skillPackageMaxStoredBytesPerTenant: parsePositiveInt(
      env.ORCA_SKILL_PACKAGE_MAX_STORED_BYTES_PER_TENANT,
      2 * 1024 * 1024 * 1024
    ),
    skillPackageUploadTtlSeconds: parsePositiveInt(
      env.ORCA_SKILL_PACKAGE_UPLOAD_TTL_SECONDS,
      900
    ),
    skillPackageUploadEnabled: parseBoolean(env.ORCA_SKILL_PACKAGE_UPLOAD_ENABLED),
    skillRemoteInstallEnabled: parseBoolean(env.ORCA_SKILL_REMOTE_INSTALL_ENABLED),
    skillSharingEnabled: parseBoolean(env.ORCA_SKILL_SHARING_ENABLED),
    skillsDatabaseUrl: env.ORCA_SKILLS_DATABASE_URL ?? null,
    usercontentBaseUrl
  }
}

function parseEnvironment(value: string | undefined): RuntimeEnvironment {
  if (value === 'staging' || value === 'production') {
    return value
  }
  return 'local'
}

function parsePositiveInt(value: string | undefined, fallback: number): number {
  if (!value) {
    return fallback
  }

  const parsed = Number.parseInt(value, 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

function parseCsv(value: string | undefined): string[] {
  if (!value) {
    return []
  }

  return value
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
}

function parseBoolean(value: string | undefined): boolean {
  return value === '1' || value === 'true'
}

function trimTrailingSlash(value: string): string {
  return value.replace(/\/$/, '')
}
