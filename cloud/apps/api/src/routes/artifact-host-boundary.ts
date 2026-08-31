import type { FastifyReply, FastifyRequest } from 'fastify'
import type { ApiConfig } from '../config.js'

const USERCONTENT_PATH_PREFIX = '/usercontent/'

export function enforceArtifactHostBoundary(config: ApiConfig) {
  const usercontentUrl = new URL(config.usercontentBaseUrl)
  const usercontentHost = normalizeHost(usercontentUrl.host, usercontentUrl.protocol)
  const shareUrl = new URL(config.shareBaseUrl)
  const shareHost = normalizeHost(shareUrl.host, shareUrl.protocol)

  return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    if (usercontentHost === shareHost) {
      return
    }

    const requestHost = normalizeHost(request.headers.host, usercontentUrl.protocol)
    const isUsercontentRequest = request.url.startsWith(USERCONTENT_PATH_PREFIX)
    if ((requestHost === usercontentHost) !== isUsercontentRequest) {
      await reply.code(404).send({ code: 'not_found', message: 'Route not found.' })
    }
  }
}

function normalizeHost(host: string | undefined, protocol: string): string {
  if (!host) {
    return ''
  }
  try {
    return new URL(`${protocol}//${host.trim()}`).host.toLowerCase()
  } catch {
    return ''
  }
}
