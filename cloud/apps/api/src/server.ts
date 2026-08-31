import cors from '@fastify/cors'
import helmet from '@fastify/helmet'
import rateLimit from '@fastify/rate-limit'
import sensible from '@fastify/sensible'
import Fastify, { type FastifyInstance } from 'fastify'
import { ArtifactService } from './artifacts/artifact-service.js'
import {
  createArtifactDistributedRateLimiter,
  type ArtifactDistributedRateLimiter
} from './artifacts/artifact-distributed-rate-limiter.js'
import { createArtifactStore } from './artifacts/artifact-store.js'
import {
  createArtifactAccessTokenVerifier,
  type ArtifactAccessTokenVerifier
} from './auth/artifact-access-token-verifier.js'
import type { ApiConfig } from './config.js'
import { enforceArtifactHostBoundary } from './routes/artifact-host-boundary.js'
import { registerArtifactRoutes } from './routes/artifacts.js'
import { registerHealthRoutes } from './routes/health.js'
import { registerSkillPackageRoutes } from './routes/skill-packages.js'
import {
  migrateSkillDatabase,
  type SkillDatabaseMigrationRunner
} from './skills/skill-database.js'
import { createSkillDatabaseMigrationObserver } from './skills/skill-database-observability.js'
import {
  createSkillPackageRuntime,
  type SkillPackageRuntimeFactory
} from './skills/skill-package-runtime.js'
import { createSkillRuntimeObserver } from './skills/skill-runtime-observability.js'
import {
  SkillRuntimeReadiness,
  type SkillRuntimeReadinessOptions
} from './skills/skill-runtime-readiness.js'

export async function createServer(
  config: ApiConfig,
  accessTokens: ArtifactAccessTokenVerifier = createArtifactAccessTokenVerifier(config),
  artifactRateLimiter: ArtifactDistributedRateLimiter = createArtifactDistributedRateLimiter(config),
  skillRuntimeFactory: SkillPackageRuntimeFactory = createSkillPackageRuntime,
  skillDatabaseMigration: SkillDatabaseMigrationRunner = migrateSkillDatabase,
  skillReadinessOptions: SkillRuntimeReadinessOptions = {}
): Promise<FastifyInstance> {
  const app = Fastify({
    bodyLimit: config.artifactMaxBytes + 1024 * 1024,
    logger: {
      level: config.logLevel
    },
    // Cloud Run appends the client and load-balancer hops after any caller-supplied values.
    trustProxy: 2
  })

  await app.register(sensible)
  await app.register(helmet, {
    contentSecurityPolicy: false,
    xFrameOptions: false
  })
  await app.register(cors, {
    origin: config.corsOrigins.length > 0 ? [...config.corsOrigins] : false
  })
  await app.register(rateLimit, {
    global: true,
    max: 300,
    timeWindow: '1 minute'
  })
  app.addHook('onRequest', enforceArtifactHostBoundary(config))

  const skillDatabaseMigrationObserver = createSkillDatabaseMigrationObserver(app.log)
  const skillReadiness = config.skillSharingEnabled
    ? new SkillRuntimeReadiness(
        config,
        skillRuntimeFactory,
        createSkillRuntimeObserver(app.log),
        skillDatabaseMigrationObserver,
        skillReadinessOptions
      )
    : undefined

  await registerHealthRoutes(app, config, skillReadiness)
  await registerArtifactRoutes(
    app,
    config,
    new ArtifactService(config, createArtifactStore(config)),
    accessTokens,
    artifactRateLimiter
  )
  if (skillReadiness) {
    app.addHook('onClose', () => skillReadiness.close())
    await registerSkillPackageRoutes(
      app,
      config,
      async () => (await skillReadiness.getRuntime()).service,
      accessTokens
    )
    skillReadiness.warm()
  } else if (config.skillsDatabaseUrl) {
    void skillDatabaseMigration(config.skillsDatabaseUrl, skillDatabaseMigrationObserver).then(
      () => app.log.info({ event: 'orca_skill_database_ready' }, 'Skill database is ready'),
      () => undefined
    )
  }

  return app
}
