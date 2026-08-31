import { describe, expect, it } from 'vitest'
import { loadConfig } from './config.js'

const PROPELAUTH_ENV = {
  PROPELAUTH_AUTH_URL: 'https://123.propelauthtest.com',
  PROPELAUTH_API_KEY: 'key',
  PROPELAUTH_CLIENT_ID: 'cid',
  PROPELAUTH_CLIENT_SECRET: 'secret'
}

describe('config', () => {
  it('defaults to the dev IdP on loopback', () => {
    const config = loadConfig({ PORT: '9999' })
    expect(config.idp.kind).toBe('dev')
    expect(config.publicUrl).toBe('http://127.0.0.1:9999')
    expect(config.shareClientId).toBe('orca-share')
    expect(config.shareRedirectUris).toEqual([])
  })

  it('accepts HTTPS and loopback HTTP share redirects', () => {
    const config = loadConfig({
      PORT: '9999',
      ORCA_CLOUD_SHARE_REDIRECT_URIS:
        'https://share.onorca.dev/, http://localhost:45961/'
    })
    expect(config.shareRedirectUris).toEqual([
      'https://share.onorca.dev/',
      'http://localhost:45961/'
    ])
  })

  it('rejects public HTTP and fragment-bearing share redirects', () => {
    expect(() =>
      loadConfig({ PORT: '9999', ORCA_CLOUD_SHARE_REDIRECT_URIS: 'http://share.example.com/' })
    ).toThrow(/Invalid Orca Share redirect URI/)
    expect(() =>
      loadConfig({ PORT: '9999', ORCA_CLOUD_SHARE_REDIRECT_URIS: 'https://share.example.com/#x' })
    ).toThrow(/Invalid Orca Share redirect URI/)
  })

  it('refuses the dev IdP on a public URL unless explicitly forced', () => {
    expect(() => loadConfig({ ORCA_CLOUD_PUBLIC_URL: 'https://orca-cloud.example.com' })).toThrow(
      /Refusing to run the dev identity provider/
    )
    const forced = loadConfig({
      ORCA_CLOUD_PUBLIC_URL: 'https://orca-cloud.example.com',
      ORCA_CLOUD_ALLOW_DEV_IDP: '1',
      ORCA_CLOUD_SIGNING_KEY_PEM: 'pem'
    })
    expect(forced.idp.kind).toBe('dev')
  })

  it('requires an explicit signing key on a non-loopback URL', () => {
    // A deployed instance must not fall back to a key persisted in the data
    // dir — that key is non-portable and could ship in an image.
    expect(() =>
      loadConfig({ ...PROPELAUTH_ENV, ORCA_CLOUD_PUBLIC_URL: 'https://orca-cloud.example.com' })
    ).toThrow(/without ORCA_CLOUD_SIGNING_KEY_PEM/)
    const ok = loadConfig({
      ...PROPELAUTH_ENV,
      ORCA_CLOUD_PUBLIC_URL: 'https://orca-cloud.example.com',
      ORCA_CLOUD_SIGNING_KEY_PEM: 'pem'
    })
    expect(ok.idp.kind).toBe('propelauth')
  })

  it('selects PropelAuth implicitly when its values are present', () => {
    const config = loadConfig(PROPELAUTH_ENV)
    expect(config.idp).toMatchObject({ kind: 'propelauth', authUrl: PROPELAUTH_ENV.PROPELAUTH_AUTH_URL })
  })

  it('fails loudly when PropelAuth is half-configured', () => {
    expect(() =>
      loadConfig({ PROPELAUTH_AUTH_URL: PROPELAUTH_ENV.PROPELAUTH_AUTH_URL })
    ).toThrow(/not all set/)
  })

  it('surfaces DATABASE_URL in config', () => {
    const config = loadConfig({ PORT: '9999', DATABASE_URL: 'postgres://user@localhost:5432/orca' })
    expect(config.databaseUrl).toBe('postgres://user@localhost:5432/orca')
  })

  it('leaves databaseUrl undefined when DATABASE_URL is unset', () => {
    const config = loadConfig({ PORT: '9999' })
    expect(config.databaseUrl).toBeUndefined()
  })

  it('enables only a complete exact environment GitHub smoke identity', () => {
    const githubSmoke = {
      ORCA_CLOUD_GITHUB_SMOKE_REPOSITORY: 'stablyai/orca',
      ORCA_CLOUD_GITHUB_SMOKE_REPOSITORY_ID: '1183888342',
      ORCA_CLOUD_GITHUB_SMOKE_OWNER_ID: '127256420',
      ORCA_CLOUD_GITHUB_SMOKE_WORKFLOW_REF:
        'stablyai/orca/.github/workflows/cloud-deploy-staging.yml@refs/heads/main',
      ORCA_CLOUD_GITHUB_SMOKE_REF: 'refs/heads/main',
      ORCA_CLOUD_GITHUB_SMOKE_ENVIRONMENT: 'staging',
      ORCA_CLOUD_GITHUB_SMOKE_EVENT_NAME: 'workflow_dispatch'
    }
    expect(loadConfig({ PORT: '9999', ...githubSmoke }).githubSmokeIdentity).toMatchObject({
      repository: 'stablyai/orca',
      environment: 'staging'
    })
    expect(() =>
      loadConfig({ PORT: '9999', ...githubSmoke, ORCA_CLOUD_GITHUB_SMOKE_REF: undefined })
    ).toThrow(/must be complete/)
    expect(() =>
      loadConfig({
        PORT: '9999',
        ...githubSmoke,
        ORCA_CLOUD_GITHUB_SMOKE_WORKFLOW_REF:
          'stablyai/orca/.github/workflows/cloud-deploy-production.yml@refs/heads/main'
      })
    ).toThrow(/is unsafe/)
    expect(() =>
      loadConfig({
        ...PROPELAUTH_ENV,
        ...githubSmoke,
        ORCA_CLOUD_PUBLIC_URL: 'https://login.onorca.dev',
        ORCA_CLOUD_SIGNING_KEY_PEM: 'pem'
      })
    ).toThrow(/is unsafe/)
    expect(
      loadConfig({
        ...PROPELAUTH_ENV,
        ...githubSmoke,
        ORCA_CLOUD_PUBLIC_URL: 'https://login.onorca.dev',
        ORCA_CLOUD_SIGNING_KEY_PEM: 'pem',
        ORCA_CLOUD_GITHUB_SMOKE_WORKFLOW_REF:
          'stablyai/orca/.github/workflows/cloud-deploy-production.yml@refs/heads/main',
        ORCA_CLOUD_GITHUB_SMOKE_ENVIRONMENT: 'production'
      }).githubSmokeIdentity
    ).toMatchObject({ repository: 'stablyai/orca', environment: 'production' })
  })
})
