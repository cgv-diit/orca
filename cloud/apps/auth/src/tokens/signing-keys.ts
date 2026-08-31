import { createHash, generateKeyPairSync, createPrivateKey, createPublicKey } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { KeyObject } from 'node:crypto'
import { exportJWK } from 'jose'

export type SigningKeys = {
  privateKey: KeyObject
  publicKey: KeyObject
  keyId: string
  jwks: () => Promise<{ keys: Record<string, unknown>[] }>
}

function keyIdFor(publicKey: KeyObject): string {
  const spki = publicKey.export({ type: 'spki', format: 'der' })
  return createHash('sha256').update(spki).digest('base64url').slice(0, 16)
}

// Production supplies ORCA_CLOUD_SIGNING_KEY_PEM; development falls back to a
// generated key persisted in the data dir so restarts don't invalidate
// sessions mid-development.
export function loadSigningKeys(dataDir: string, pemFromEnv: string | undefined): SigningKeys {
  let privateKey: KeyObject
  if (pemFromEnv) {
    privateKey = createPrivateKey(pemFromEnv)
  } else {
    const keyPath = join(dataDir, 'dev-signing-key.pem')
    if (existsSync(keyPath)) {
      privateKey = createPrivateKey(readFileSync(keyPath, 'utf8'))
    } else {
      const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' })
      mkdirSync(dataDir, { recursive: true })
      writeFileSync(keyPath, pair.privateKey.export({ type: 'pkcs8', format: 'pem' }), {
        mode: 0o600
      })
      privateKey = pair.privateKey
    }
  }
  const publicKey = createPublicKey(privateKey)
  const keyId = keyIdFor(publicKey)
  return {
    privateKey,
    publicKey,
    keyId,
    jwks: async () => {
      const jwk = await exportJWK(publicKey)
      return { keys: [{ ...jwk, kid: keyId, use: 'sig', alg: 'ES256' }] }
    }
  }
}
