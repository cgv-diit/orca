import { pathToFileURL } from 'node:url'
import { deployArtifactApi, parseArguments } from './deploy-artifact-api.mjs'
import { requestGitHubSmokeTokens } from './github-smoke-token.mjs'

export async function deployGitHubOidcArtifactApi(argv, overrides = {}) {
  const config = parseArguments(argv)
  const requestTokens = overrides.requestTokens ?? requestGitHubSmokeTokens
  const deploy = overrides.deploy ?? deployArtifactApi
  const tokens = await requestTokens(config['auth-origin'])
  return deploy(config, {}, { ownerToken: tokens.owner.accessToken })
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  deployGitHubOidcArtifactApi(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  })
}
