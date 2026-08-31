import type {
  IdentityAssertion,
  IdentityProvider,
  IdpAuthorizeArgs,
  IdpCallbackArgs
} from './identity-provider.js'
import { IdentityProviderError } from './identity-provider.js'

// Local-development IdP: a first-party login form instead of a hosted
// provider, so contributors can exercise the full authorize -> callback ->
// session pipeline with zero PropelAuth credentials. Never enable outside
// development; it asserts whatever identity the form submits.
export class DevIdentityProvider implements IdentityProvider {
  readonly name = 'dev'

  constructor(private readonly publicUrl: string) {}

  buildAuthorizeUrl(args: IdpAuthorizeArgs): string {
    const url = new URL('/dev/idp/login', `${this.publicUrl}/`)
    url.searchParams.set('state', args.upstreamState)
    return url.toString()
  }

  async completeCallback(args: IdpCallbackArgs): Promise<IdentityAssertion> {
    if (args.query.error) {
      throw new IdentityProviderError('dev login cancelled', args.query.error === 'access_denied')
    }
    const email = args.query.dev_email?.trim()
    if (!email || !email.includes('@')) {
      throw new IdentityProviderError('dev login requires dev_email')
    }
    return {
      provider: this.name,
      // Email doubles as the stable dev subject so repeat logins map to the
      // same Orca user.
      providerUserId: email.toLowerCase(),
      email,
      displayName: args.query.dev_name?.trim() || undefined,
      organizations: parseDevOrgs(args.query.dev_orgs)
    }
  }
}

// Form encoding: "Acme:admin,Beta Corp" -> two orgs, first with role admin.
function parseDevOrgs(raw: string | undefined): IdentityAssertion['organizations'] {
  if (!raw?.trim()) {
    return []
  }
  const organizations: IdentityAssertion['organizations'] = []
  for (const entry of raw.split(',')) {
    const [name, role] = entry.split(':').map((part) => part.trim())
    if (!name) {
      continue
    }
    organizations.push({
      providerOrgId: `dev-org-${name.toLowerCase().replace(/\s+/g, '-')}`,
      name,
      role: role || undefined
    })
  }
  return organizations
}

export function renderDevLoginPage(args: { callbackUrl: string; upstreamState: string }): string {
  const cancelUrl = new URL(args.callbackUrl)
  cancelUrl.searchParams.set('state', args.upstreamState)
  cancelUrl.searchParams.set('error', 'access_denied')
  return `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Orca Cloud dev sign-in</title>
<style>
  body { font-family: system-ui, sans-serif; max-width: 26rem; margin: 4rem auto; color: #1a1a1a; }
  label { display: block; margin: 0.75rem 0 0.25rem; font-size: 0.85rem; color: #555; }
  input { width: 100%; padding: 0.5rem; font-size: 1rem; box-sizing: border-box; }
  button { margin-top: 1.25rem; padding: 0.55rem 1.4rem; font-size: 1rem; cursor: pointer; }
  .cancel { margin-left: 1rem; font-size: 0.9rem; }
</style></head>
<body>
<h2>Orca Cloud (development)</h2>
<p>This is the local fake identity provider. Nothing here contacts PropelAuth.</p>
<form method="GET" action="${args.callbackUrl}">
  <input type="hidden" name="state" value="${escapeHtml(args.upstreamState)}">
  <label for="dev_email">Email</label>
  <input id="dev_email" name="dev_email" value="dev@orca.local" autofocus>
  <label for="dev_name">Display name</label>
  <input id="dev_name" name="dev_name" value="Dev User">
  <label for="dev_orgs">Organizations (Name:role, comma-separated)</label>
  <input id="dev_orgs" name="dev_orgs" value="Acme:admin,Orca Labs:member">
  <button type="submit">Sign in</button>
  <a class="cancel" href="${cancelUrl.toString()}">Cancel</a>
</form>
</body>
</html>`
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}
