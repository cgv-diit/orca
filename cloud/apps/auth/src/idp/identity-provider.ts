// The only boundary the rest of orca-cloud sees for "who signed in".
// PropelAuth (or any future OIDC provider) stays behind this interface so a
// provider change never renames Orca-owned IDs or reshapes desktop responses.
export type IdentityAssertion = {
  provider: string
  providerUserId: string
  email: string
  displayName?: string | undefined
  organizations: Array<{ providerOrgId: string; name: string; role?: string | undefined }>
}

export type IdpAuthorizeArgs = {
  upstreamState: string
  upstreamNonce: string
  callbackUrl: string
}

export type IdpCallbackArgs = {
  query: Record<string, string | undefined>
  upstreamNonce: string
  callbackUrl: string
}

export interface IdentityProvider {
  readonly name: string
  buildAuthorizeUrl(args: IdpAuthorizeArgs): string | Promise<string>
  completeCallback(args: IdpCallbackArgs): Promise<IdentityAssertion>
}

export class IdentityProviderError extends Error {
  constructor(
    message: string,
    public readonly userCancelled = false
  ) {
    super(message)
    this.name = 'IdentityProviderError'
  }
}
