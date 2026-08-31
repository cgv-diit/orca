import type { FastifyInstance } from 'fastify'
import type { ApiConfig } from '../config.js'
import type { SkillRuntimeReadinessSnapshot } from '../skills/skill-runtime-readiness.js'
import {
  isShareHost,
  renderArtifactUploadPage,
  uploadPageContentSecurityPolicy
} from './artifact-upload-page.js'

type SkillReadiness = {
  snapshot(): SkillRuntimeReadinessSnapshot
}

export async function registerHealthRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  skillReadiness?: SkillReadiness
): Promise<void> {
  app.get('/', async (request, reply) => {
    if (isShareHost(request.headers.host, config.shareBaseUrl, config.shareHostAliases)) {
      return reply
        .type('text/html; charset=utf-8')
        .header('content-security-policy', uploadPageContentSecurityPolicy(config))
        .send(renderArtifactUploadPage(config))
    }

    return {
      ok: true,
      service: 'orca-cloud-api',
      environment: config.environment,
      message: 'Orca Cloud API is running. Shared artifacts are served at /a/:slug.',
      endpoints: {
        health: '/health',
        readiness: '/ready',
        artifactViewer: '/a/:slug'
      }
    }
  })

  app.get('/health', async () => ({
    ok: true,
    service: 'orca-cloud-api',
    environment: config.environment
  }))

  app.get('/ready', async () => ({
    ok: true,
    service: 'orca-cloud-api',
    environment: config.environment,
    components: {
      artifacts: 'ready',
      ...(skillReadiness ? { skillPackages: skillReadiness.snapshot().status } : {})
    }
  }))
}
