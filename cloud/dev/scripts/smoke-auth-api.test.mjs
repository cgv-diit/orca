import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const run = promisify(execFile)
const smokeScript = fileURLToPath(new URL('./smoke-auth-api.mjs', import.meta.url))
const expectedEnvironment = {
  ORCA_EXPECTED_AUTH_PUBLIC_URL: 'https://login.onorca.dev',
  ORCA_EXPECTED_SHARE_CLIENT_ID: 'orca-share',
  ORCA_EXPECTED_SHARE_REDIRECT_URI: 'https://share.onorca.dev/',
  ORCA_EXPECTED_PROPELAUTH_AUTH_URL: 'https://auth.onorca.dev',
  ORCA_EXPECTED_PROPELAUTH_CLIENT_ID: 'propel-client'
}

test('smokes a valid orca-share redirect to the configured PropelAuth tenant', async () => {
  const server = await authServer('https://auth.onorca.dev')
  try {
    const { stdout } = await run(process.execPath, [smokeScript, server.origin], {
      env: { ...process.env, ...expectedEnvironment }
    })
    assert.match(stdout, /auth smoke passed/)
  } finally {
    server.close()
  }
})

test('rejects a valid authorize flow that redirects to another upstream', async () => {
  const server = await authServer('https://evil.example.com')
  try {
    await assert.rejects(
      run(process.execPath, [smokeScript, server.origin], {
        env: { ...process.env, ...expectedEnvironment }
      }),
      /unexpected origin/
    )
  } finally {
    server.close()
  }
})

async function authServer(upstreamOrigin) {
  const server = createServer((request, response) => {
    const url = new URL(request.url, 'http://localhost')
    if (url.pathname === '/health') return json(response, { ok: true })
    if (url.pathname === '/.well-known/jwks.json') {
      return json(response, { keys: [{ kty: 'EC' }] })
    }
    if (url.pathname === '/v1/desktop/auth/authorize') {
      if (url.searchParams.get('redirect_uri') === 'https://evil.example.com/cb') {
        response.writeHead(400).end()
        return
      }
      if (
        url.searchParams.get('client_id') !== 'orca-share' ||
        url.searchParams.get('redirect_uri') !== 'https://share.onorca.dev/' ||
        url.searchParams.get('code_challenge_method') !== 'S256'
      ) {
        response.writeHead(400).end()
        return
      }
      const location = new URL('/propelauth/oauth/authorize', upstreamOrigin)
      location.search = new URLSearchParams({
        client_id: 'propel-client',
        redirect_uri: 'https://login.onorca.dev/v1/desktop/auth/callback',
        response_type: 'code',
        prompt: 'login',
        state: 'upstream-state',
        nonce: 'upstream-nonce'
      }).toString()
      response.writeHead(302, { location: location.toString() }).end()
      return
    }
    response.writeHead(404).end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  return Object.assign(server, { origin: `http://127.0.0.1:${address.port}` })
}

function json(response, body) {
  response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body))
}
