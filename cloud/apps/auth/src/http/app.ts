import { Hono } from 'hono'
import { cors } from 'hono/cors'
import type { OrcaCloudConfig } from '../config.js'
import type { SqlClient } from '../db/database.js'
import type { SigningKeys } from '../tokens/signing-keys.js'
import type { IdentityProvider } from '../idp/identity-provider.js'
import type { OrgDirectory } from '../accounts/org-directory.js'
import { findAuthorizeRequestByUpstreamState } from '../auth/authorize-requests.js'
import { renderDevLoginPage } from '../idp/dev-identity-provider.js'
import { desktopAuthRoutes } from './desktop-auth-routes.js'
import { orgMembersRoutes } from './org-members-routes.js'
import { relayTokenRoute } from './relay-token-route.js'
import {
  createGitHubSmokeIdentityVerifier,
  type GitHubSmokeIdentityVerifier
} from '../auth/github-smoke-identity.js'
import { githubSmokeTokenRoute } from './github-smoke-token-route.js'

export type AppContext = {
  db: SqlClient
  config: OrcaCloudConfig
  keys: SigningKeys
  idp: IdentityProvider
  orgDirectory: OrgDirectory
  githubSmokeVerifier?: GitHubSmokeIdentityVerifier
}

export function createApp(ctx: AppContext): Hono {
  const app = new Hono()

  const shareOrigins = Array.from(
    new Set(ctx.config.shareRedirectUris.map((redirectUri) => new URL(redirectUri).origin))
  )
  if (shareOrigins.length > 0) {
    app.use(
      '/v1/desktop/auth/*',
      cors({
        origin: shareOrigins,
        allowHeaders: ['authorization', 'content-type'],
        allowMethods: ['GET', 'POST', 'OPTIONS']
      })
    )
  }

  // Not /healthz: Google Front End reserves that exact path on *.run.app and
  // returns its own 404 before the request reaches the container.
  app.get('/health', (c) => c.json({ ok: true }))
  app.get('/.well-known/jwks.json', async (c) => c.json(await ctx.keys.jwks()))

  app.route('/v1/desktop/auth', desktopAuthRoutes(ctx))
  app.route('/v1/desktop/auth/relay-token', relayTokenRoute(ctx))
  app.route('/v1/desktop/orgs', orgMembersRoutes(ctx))
  if (ctx.config.githubSmokeIdentity) {
    app.route(
      '/v1/internal/github-smoke-token',
      githubSmokeTokenRoute({
        config: ctx.config,
        db: ctx.db,
        keys: ctx.keys,
        verifier: ctx.githubSmokeVerifier ?? createGitHubSmokeIdentityVerifier(ctx.config)
      })
    )
  }

  // The dev IdP's login form only exists when the dev provider is active;
  // production deployments never expose it.
  if (ctx.idp.name === 'dev') {
    app.get('/dev/idp/login', async (c) => {
      const upstreamState = c.req.query('state')
      const request = upstreamState
        ? await findAuthorizeRequestByUpstreamState(ctx.db, upstreamState)
        : null
      if (!upstreamState || !request || request.expiresAt <= Date.now()) {
        return c.text('Unknown or expired sign-in attempt. Return to Orca and try again.', 400)
      }
      return c.html(
        renderDevLoginPage({
          callbackUrl: `${ctx.config.publicUrl}/v1/desktop/auth/callback`,
          upstreamState
        })
      )
    })
  }

  return app
}
