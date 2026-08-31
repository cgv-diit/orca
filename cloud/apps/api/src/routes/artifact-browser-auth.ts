import type { ApiConfig } from '../config.js'

export function renderArtifactBrowserAuthScript(config: ApiConfig): string {
  const authBaseUrl = inlineJson(config.authBaseUrl)
  const clientId = inlineJson(config.shareClientId)

  return `<script>
(() => {
  const authBaseUrl = ${authBaseUrl}
  const clientId = ${clientId}
  const sessionKey = 'orca-share-auth-session'
  const transactionKey = 'orca-share-auth-transaction'
  const profileKey = 'orca-share-local-profile-id'
  const authRequestTimeoutMs = 15_000
  let refreshTask = null

  async function initialize() {
    const params = new URLSearchParams(window.location.search)
    if (params.has('code') || params.has('error')) {
      return completeSignIn(params)
    }
    const session = readSession()
    try {
      return await refreshSession(session)
    } catch {
      return session
    }
  }

  async function beginSignIn() {
    const verifier = randomValue(48)
    const transaction = {
      verifier,
      challenge: await sha256Base64Url(verifier),
      state: randomValue(24),
      nonce: randomValue(24),
      localProfileId: readLocalProfileId(),
      redirectUri: new URL('/', window.location.origin).toString()
    }
    writeJson(transactionKey, transaction)
    const url = new URL('/v1/desktop/auth/authorize', authBaseUrl)
    url.searchParams.set('client_id', clientId)
    url.searchParams.set('response_type', 'code')
    url.searchParams.set('redirect_uri', transaction.redirectUri)
    url.searchParams.set('scope', 'openid')
    url.searchParams.set('nonce', transaction.nonce)
    url.searchParams.set('state', transaction.state)
    url.searchParams.set('code_challenge', transaction.challenge)
    url.searchParams.set('code_challenge_method', 'S256')
    url.searchParams.set('local_profile_id', transaction.localProfileId)
    window.location.assign(url.toString())
  }

  async function completeSignIn(params) {
    const transaction = readJson(transactionKey)
    sessionStorage.removeItem(transactionKey)
    cleanCallbackUrl()
    if (!transaction || params.get('state') !== transaction.state) {
      throw new Error('This sign-in attempt is no longer valid. Try again.')
    }
    if (params.has('error')) {
      throw new Error(params.get('error') === 'access_denied' ? 'Sign-in was cancelled.' : 'Sign-in failed.')
    }
    const session = await authRequest('/v1/desktop/auth/session', {
      code: params.get('code'),
      codeVerifier: transaction.verifier,
      nonce: transaction.nonce,
      redirectUri: transaction.redirectUri,
      state: transaction.state,
      localProfileId: transaction.localProfileId
    })
    writeJson(sessionKey, session)
    return session
  }

  async function accessToken() {
    const session = await refreshSession(readSession())
    return session?.accessToken ?? null
  }

  async function refreshSession(session) {
    if (!session) {
      return null
    }
    if (Number(session.expiresAt) > Date.now() + 60_000) {
      return session
    }
    const refreshToken = session.refreshToken
    if (refreshTask?.refreshToken === refreshToken) {
      return refreshTask.promise
    }
    const promise = (async () => {
      try {
        const refreshed = await authRequest('/v1/desktop/auth/refresh', { refreshToken })
        if (!isSession(refreshed)) {
          throw new Error('Orca authentication returned an invalid session.')
        }
        if (readSession()?.refreshToken !== refreshToken) {
          return null
        }
        writeJson(sessionKey, refreshed)
        return refreshed
      } catch (error) {
        if (
          error instanceof AuthRequestError &&
          error.status === 401 &&
          error.code === 'invalid_refresh_token' &&
          readSession()?.refreshToken === refreshToken
        ) {
          sessionStorage.removeItem(sessionKey)
          return null
        }
        throw error
      }
    })()
    const task = { refreshToken, promise }
    refreshTask = task
    try {
      return await promise
    } finally {
      if (refreshTask === task) {
        refreshTask = null
      }
    }
  }

  async function signOut() {
    const session = readSession()
    sessionStorage.removeItem(sessionKey)
    if (session?.refreshToken) {
      await authRequest('/v1/desktop/auth/logout', { refreshToken: session.refreshToken }).catch(() => {})
    }
  }

  async function authRequest(path, body) {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), authRequestTimeoutMs)
    try {
      const response = await fetch(new URL(path, authBaseUrl), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        redirect: 'error',
        signal: controller.signal
      })
      const responseBody = await response.json().catch(() => ({}))
      if (!response.ok) {
        throw new AuthRequestError(
          response.status,
          typeof responseBody.error === 'string' ? responseBody.error : null
        )
      }
      return responseBody
    } catch (error) {
      if (controller.signal.aborted) {
        throw new Error('Orca authentication timed out.')
      }
      throw error
    } finally {
      clearTimeout(timeout)
    }
  }

  class AuthRequestError extends Error {
    constructor(status, code) {
      super('Orca authentication failed.')
      this.status = status
      this.code = code
    }
  }

  function readSession() {
    const value = readJson(sessionKey)
    return isSession(value) ? value : null
  }

  function isSession(value) {
    return Boolean(
      value &&
      typeof value.accessToken === 'string' &&
      value.accessToken &&
      typeof value.refreshToken === 'string' &&
      value.refreshToken &&
      Number.isFinite(Number(value.expiresAt))
    )
  }

  function readLocalProfileId() {
    const existing = sessionStorage.getItem(profileKey)
    if (existing) {
      return existing
    }
    const created = \`share-\${randomValue(18)}\`
    sessionStorage.setItem(profileKey, created)
    return created
  }

  function randomValue(byteLength) {
    const bytes = crypto.getRandomValues(new Uint8Array(byteLength))
    return base64Url(bytes)
  }

  async function sha256Base64Url(value) {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
    return base64Url(new Uint8Array(digest))
  }

  function base64Url(bytes) {
    let value = ''
    bytes.forEach((byte) => { value += String.fromCharCode(byte) })
    return btoa(value).replace(/\\+/g, '-').replace(/\\\//g, '_').replace(/=+$/, '')
  }

  function readJson(key) {
    try {
      return JSON.parse(sessionStorage.getItem(key) ?? 'null')
    } catch {
      return null
    }
  }

  function writeJson(key, value) {
    sessionStorage.setItem(key, JSON.stringify(value))
  }

  function cleanCallbackUrl() {
    history.replaceState({}, '', \`\${location.pathname}\${location.hash}\`)
  }

  window.orcaShareAuth = { accessToken, beginSignIn, initialize, signOut }
})()
</script>`
}

function inlineJson(value: string): string {
  return JSON.stringify(value).replaceAll('<', '\\u003c')
}
