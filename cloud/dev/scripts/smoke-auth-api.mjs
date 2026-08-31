// Smoke test for the auth service: health, JWKS shape, and authorize-endpoint
// input validation. No credentials required; safe against any environment.
const base = process.argv[2]?.replace(/\/$/, '')
const expectedPublicUrl = process.env.ORCA_EXPECTED_AUTH_PUBLIC_URL?.replace(/\/$/, '')
const expectedShareClientId = process.env.ORCA_EXPECTED_SHARE_CLIENT_ID
const expectedShareRedirectUri = process.env.ORCA_EXPECTED_SHARE_REDIRECT_URI
const expectedPropelAuthUrl = process.env.ORCA_EXPECTED_PROPELAUTH_AUTH_URL?.replace(/\/$/, '')
const expectedPropelAuthClientId = process.env.ORCA_EXPECTED_PROPELAUTH_CLIENT_ID
if (!base) {
  console.error('usage: node smoke-auth-api.mjs <base-url>')
  process.exit(1)
}

const fail = (message) => {
  console.error(`SMOKE FAIL: ${message}`)
  process.exit(1)
}

const health = await request(`${base}/health`)
if (!health.ok) fail(`/health returned ${health.status}`)

const jwks = await request(`${base}/.well-known/jwks.json`)
if (!jwks.ok) fail(`jwks returned ${jwks.status}`)
const keys = (await jwks.json()).keys
if (!Array.isArray(keys) || keys.length === 0 || keys[0].kty !== 'EC') {
  fail('jwks missing EC signing key')
}

// Invalid redirect_uri must be rejected outright, never redirected.
const authorize = await request(
  `${base}/v1/desktop/auth/authorize?client_id=x&redirect_uri=${encodeURIComponent('https://evil.example.com/cb')}`,
  { redirect: 'manual' }
)
if (authorize.status !== 400) fail(`authorize with bad redirect returned ${authorize.status}`)

const authorizeExpectations = [
  expectedPublicUrl,
  expectedShareClientId,
  expectedShareRedirectUri,
  expectedPropelAuthUrl,
  expectedPropelAuthClientId
]
if (authorizeExpectations.some(Boolean) && !authorizeExpectations.every(Boolean)) {
  fail('valid authorize smoke expectations are only partially configured')
}
if (authorizeExpectations.every(Boolean)) {
  const state = 'auth-deploy-smoke-state'
  const nonce = 'auth-deploy-smoke-nonce'
  const validAuthorizeUrl = new URL('/v1/desktop/auth/authorize', `${base}/`)
  validAuthorizeUrl.search = new URLSearchParams({
    client_id: expectedShareClientId,
    redirect_uri: new URL(expectedShareRedirectUri).toString(),
    response_type: 'code',
    code_challenge_method: 'S256',
    code_challenge: 'A'.repeat(43),
    state,
    nonce,
    local_profile_id: 'auth-deploy-smoke-profile',
    scope: 'openid profile email'
  }).toString()
  const validAuthorize = await request(validAuthorizeUrl, { redirect: 'manual' })
  if (validAuthorize.status !== 302) {
    fail(`valid orca-share authorize returned ${validAuthorize.status}`)
  }
  const locationHeader = validAuthorize.headers.get('location')
  if (!locationHeader) fail('valid orca-share authorize omitted its PropelAuth redirect')
  const location = new URL(locationHeader)
  const expectedUpstream = new URL(expectedPropelAuthUrl)
  if (location.origin !== expectedUpstream.origin) {
    fail(`valid orca-share authorize redirected to unexpected origin ${location.origin}`)
  }
  if (location.searchParams.get('client_id') !== expectedPropelAuthClientId) {
    fail('PropelAuth redirect used an unexpected client id')
  }
  if (
    location.searchParams.get('redirect_uri') !==
    `${expectedPublicUrl}/v1/desktop/auth/callback`
  ) {
    fail('PropelAuth redirect used an unexpected callback URL')
  }
  for (const [name, value] of [
    ['response_type', 'code'],
    ['prompt', 'login']
  ]) {
    if (location.searchParams.get(name) !== value) fail(`PropelAuth redirect has invalid ${name}`)
  }
  for (const name of ['state', 'nonce']) {
    if (!location.searchParams.get(name)) fail(`PropelAuth redirect omitted ${name}`)
  }
}

console.log(`auth smoke passed for ${base}`)

function request(url, init = {}) {
  return fetch(url, { ...init, signal: AbortSignal.timeout(15_000) })
}
