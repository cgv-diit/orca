import {
  constants,
  createCipheriv,
  createPublicKey,
  publicEncrypt,
  randomBytes
} from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { requestGitHubSmokeTokens } from './github-smoke-token.mjs'

const PUBLIC_KEY_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/

export async function encryptGitHubSmokeOwnerToken(options, dependencies = {}) {
  const requestTokens = dependencies.requestTokens ?? requestGitHubSmokeTokens
  const random = dependencies.randomBytes ?? randomBytes
  const publicKey = parsePublicKey(options.publicKey)
  const tokens = await requestTokens(options.authOrigin)
  const key = random(32)
  const iv = random(12)
  const plaintext = Buffer.from(tokens.owner.accessToken, 'utf8')
  try {
    const cipher = createCipheriv('aes-256-gcm', key, iv)
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()])
    const wrappedKey = publicEncrypt(
      {
        key: publicKey,
        oaepHash: 'sha256',
        padding: constants.RSA_PKCS1_OAEP_PADDING
      },
      key
    )
    const envelope = {
      schemaVersion: 1,
      keyAlgorithm: 'RSA-OAEP-3072-SHA256',
      contentAlgorithm: 'AES-256-GCM',
      expiresAt: tokens.owner.expiresAt,
      wrappedKey: wrappedKey.toString('base64'),
      iv: iv.toString('base64'),
      authTag: cipher.getAuthTag().toString('base64'),
      ciphertext: ciphertext.toString('base64')
    }
    await writeFile(options.output, `${JSON.stringify(envelope)}\n`, { mode: 0o600 })
    return envelope
  } finally {
    plaintext.fill(0)
    key.fill(0)
  }
}

function parsePublicKey(encoded) {
  if (
    typeof encoded !== 'string' ||
    encoded.length < 256 ||
    encoded.length > 1024 ||
    !PUBLIC_KEY_PATTERN.test(encoded)
  ) {
    throw new Error('public key must be a base64-encoded RSA-3072 SPKI key')
  }
  const der = Buffer.from(encoded, 'base64')
  if (der.toString('base64') !== encoded) {
    throw new Error('public key must use canonical base64 encoding')
  }
  let key
  try {
    key = createPublicKey({ key: der, format: 'der', type: 'spki' })
  } catch {
    throw new Error('public key is not a valid SPKI key')
  }
  if (key.asymmetricKeyType !== 'rsa' || key.asymmetricKeyDetails?.modulusLength !== 3072) {
    throw new Error('public key must be RSA-3072')
  }
  return key
}

function parseArguments(argv) {
  const values = {}
  for (let index = 0; index < argv.length; index += 2) {
    const name = argv[index]
    const value = argv[index + 1]
    if (!name?.startsWith('--') || value === undefined) throw new Error('invalid arguments')
    values[name.slice(2)] = value
  }
  if (!values['auth-origin'] || !values['public-key'] || !values.output) {
    throw new Error('--auth-origin, --public-key, and --output are required')
  }
  return {
    authOrigin: values['auth-origin'],
    publicKey: values['public-key'],
    output: values.output
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  encryptGitHubSmokeOwnerToken(parseArguments(process.argv.slice(2)))
    .then(() => console.log('Encrypted staging smoke credential is ready.'))
    .catch((error) => {
      console.error(error instanceof Error ? error.message : 'Token encryption failed')
      process.exitCode = 1
    })
}
