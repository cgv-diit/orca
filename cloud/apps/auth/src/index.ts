import { serve } from '@hono/node-server'
import { loadConfig } from './config.js'
import { openDatabase } from './db/database.js'
import { loadSigningKeys } from './tokens/signing-keys.js'
import { DevIdentityProvider } from './idp/dev-identity-provider.js'
import { PropelAuthIdentityProvider } from './idp/propelauth-identity-provider.js'
import { DevOrgDirectory } from './accounts/dev-org-directory.js'
import { PropelAuthOrgDirectory } from './accounts/propelauth-org-directory.js'
import { createApp } from './http/app.js'
import type { IdentityProvider } from './idp/identity-provider.js'
import type { OrgDirectory } from './accounts/org-directory.js'

const config = loadConfig()
const db = await openDatabase({ databaseUrl: config.databaseUrl, dataDir: config.dataDir })
const keys = loadSigningKeys(config.dataDir, config.signingKeyPem)

let idp: IdentityProvider
let orgDirectory: OrgDirectory
if (config.idp.kind === 'propelauth') {
  idp = new PropelAuthIdentityProvider(config.idp)
  orgDirectory = new PropelAuthOrgDirectory(db, config.idp)
} else {
  idp = new DevIdentityProvider(config.publicUrl)
  orgDirectory = new DevOrgDirectory(db)
  console.warn(
    '[orca-cloud] running with the DEV identity provider — anyone can assert any identity. Local development only.'
  )
}

const app = createApp({ db, config, keys, idp, orgDirectory })

serve({ fetch: app.fetch, port: config.port }, (info) => {
  console.log(
    `[orca-cloud] listening on ${config.publicUrl} (port ${info.port}), idp=${idp.name}`
  )
})
