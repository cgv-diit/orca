export function authorizeRequestSource(
  forwardedFor: string | undefined,
  remoteAddress: string | undefined
): string {
  const chain = (forwardedFor ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
  // Google Front End appends the authoritative client and load-balancer hops.
  return chain.length >= 2 ? chain.at(-2)! : (remoteAddress ?? 'unknown')
}
