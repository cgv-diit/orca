import assert from 'node:assert/strict'
import {
  constants,
  createDecipheriv,
  generateKeyPairSync,
  privateDecrypt
} from 'node:crypto'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { encryptGitHubSmokeOwnerToken } from './encrypt-github-smoke-owner-token.mjs'

function rsaKeyPair(modulusLength = 3072) {
  return generateKeyPairSync('rsa', {
    modulusLength,
    publicKeyEncoding: { type: 'spki', format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
  })
}

test('writes only an authenticated envelope decryptable by the one-time key', async () => {
  const token = 'private-owner-token'
  const pair = rsaKeyPair()
  const directory = await mkdtemp(join(tmpdir(), 'orca-smoke-envelope-'))
  const output = join(directory, 'owner-token.json')
  const expiresAt = Date.now() + 600_000
  await encryptGitHubSmokeOwnerToken(
    {
      authOrigin: 'https://auth-staging.onorca.dev',
      publicKey: pair.publicKey.toString('base64'),
      output
    },
    {
      async requestTokens() {
        return { owner: { accessToken: token, expiresAt } }
      }
    }
  )
  const serialized = await readFile(output, 'utf8')
  assert.doesNotMatch(serialized, /private-owner-token/)
  const envelope = JSON.parse(serialized)
  const key = privateDecrypt(
    {
      key: pair.privateKey,
      oaepHash: 'sha256',
      padding: constants.RSA_PKCS1_OAEP_PADDING
    },
    Buffer.from(envelope.wrappedKey, 'base64')
  )
  const decipher = createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(envelope.iv, 'base64')
  )
  decipher.setAuthTag(Buffer.from(envelope.authTag, 'base64'))
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(envelope.ciphertext, 'base64')),
    decipher.final()
  ])
  assert.equal(decrypted.toString('utf8'), token)
  assert.equal(envelope.expiresAt, expiresAt)
})

test('rejects malformed and non-RSA-3072 public keys before requesting a token', async () => {
  let requests = 0
  const requestTokens = async () => {
    requests += 1
    throw new Error('must not request')
  }
  const directory = await mkdtemp(join(tmpdir(), 'orca-smoke-envelope-'))
  await assert.rejects(
    encryptGitHubSmokeOwnerToken(
      {
        authOrigin: 'https://auth-staging.onorca.dev',
        publicKey: 'bad',
        output: join(directory, 'a')
      },
      { requestTokens }
    ),
    /RSA-3072 SPKI/
  )
  const weak = rsaKeyPair(2048)
  await assert.rejects(
    encryptGitHubSmokeOwnerToken(
      {
        authOrigin: 'https://auth-staging.onorca.dev',
        publicKey: weak.publicKey.toString('base64'),
        output: join(directory, 'b')
      },
      { requestTokens }
    ),
    /must be RSA-3072/
  )
  assert.equal(requests, 0)
})

test('physical-host workflow is exact, staging-only, and uploads only ciphertext', async () => {
  const workflow = await readFile(
    new URL('../../../.github/workflows/cloud-skill-physical-host-staging.yml', import.meta.url),
    'utf8'
  )
  assert.match(workflow, /if: \$\{\{ github\.ref == 'refs\/heads\/main' \}\}/)
  assert.match(workflow, /environment: staging/)
  assert.match(workflow, /permissions:\n  contents: read\n  id-token: write/)
  assert.match(workflow, /encrypt-github-smoke-owner-token\.mjs/)
  assert.match(workflow, /retention-days: 1/)
  assert.match(workflow, /skill-physical-host-owner-token\.json/)
  assert.doesNotMatch(workflow, /secrets\.|google-github-actions|gcloud|accessToken/)
})
