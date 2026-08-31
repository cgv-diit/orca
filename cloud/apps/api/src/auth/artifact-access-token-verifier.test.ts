import { createServer, type Server } from 'node:http'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadConfig } from '../config.js'
import { createArtifactAccessTokenVerifier } from './artifact-access-token-verifier.js'

type GeneratedKeyPair = Awaited<ReturnType<typeof generateKeyPair>>

describe('artifact access token verifier', () => {
  let issuer = ''
  let privateKey: GeneratedKeyPair['privateKey']
  let jwksBody = ''
  let jwksAvailable = true
  let jwksRequests = 0
  let server: Server

  beforeAll(async () => {
    const keys = await generateKeyPair('ES256')
    privateKey = keys.privateKey
    const jwk = await exportJWK(keys.publicKey)
    server = createServer((_request, response) => {
      jwksRequests += 1
      if (!jwksAvailable) {
        response.statusCode = 503
        response.end('unavailable')
        return
      }
      response.setHeader('content-type', 'application/json')
      response.end(jwksBody)
    })
    jwksBody = JSON.stringify({ keys: [{ ...jwk, alg: 'ES256', kid: 'test-key', use: 'sig' }] })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') {
      throw new Error('JWKS test server did not bind to TCP.')
    }
    issuer = `http://127.0.0.1:${address.port}`
  })

  afterAll(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve()))
    )
  })

  it('accepts Orca ES256 access tokens and rejects invalid claims', async () => {
    jwksAvailable = true
    const verifier = createArtifactAccessTokenVerifier(
      loadConfig({ ORCA_CLOUD_AUTH_BASE_URL: issuer })
    )
    const valid = await signToken('orca-cloud')
    const wrongAudience = await signToken('another-service')
    const relayAsiaLoad = await signToken('orca-relay-asia-load', {
      syntheticPurpose: 'relay-asia-load'
    })

    await expect(verifier.verify(valid)).resolves.toEqual({
      status: 'valid',
      claims: {
        userId: 'usr_test',
        profileId: 'prof_test',
        orgId: 'org_test',
        email: 'test@example.com'
      }
    })
    await expect(verifier.verify(wrongAudience)).resolves.toEqual({ status: 'invalid' })
    await expect(verifier.verify(relayAsiaLoad)).resolves.toEqual({ status: 'invalid' })
    await expect(verifier.verify('not-a-jwt')).resolves.toEqual({ status: 'invalid' })
  })

  it('reports a cold JWKS outage as unavailable and recovers', async () => {
    const verifier = createArtifactAccessTokenVerifier(
      loadConfig({ ORCA_CLOUD_AUTH_BASE_URL: issuer })
    )
    const valid = await signToken('orca-cloud')
    jwksAvailable = false

    await expect(verifier.verify(valid)).resolves.toEqual({ status: 'unavailable' })

    jwksAvailable = true
    await expect(verifier.verify(valid)).resolves.toMatchObject({ status: 'valid' })
  })

  it('keeps verifying cached keys during a JWKS outage', async () => {
    const verifier = createArtifactAccessTokenVerifier(
      loadConfig({ ORCA_CLOUD_AUTH_BASE_URL: issuer })
    )
    const valid = await signToken('orca-cloud')
    jwksAvailable = true
    await expect(verifier.verify(valid)).resolves.toMatchObject({ status: 'valid' })
    const requestsAfterWarmup = jwksRequests

    jwksAvailable = false
    await expect(verifier.verify(valid)).resolves.toMatchObject({ status: 'valid' })
    expect(jwksRequests).toBe(requestsAfterWarmup)
  })

  async function signToken(
    audience: string,
    extraClaims: Record<string, unknown> = {}
  ): Promise<string> {
    return new SignJWT({
      prof: 'prof_test',
      org: 'org_test',
      email: 'test@example.com',
      ...extraClaims
    })
      .setProtectedHeader({ alg: 'ES256', kid: 'test-key' })
      .setIssuer(issuer)
      .setAudience(audience)
      .setSubject('usr_test')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(privateKey)
  }
})
