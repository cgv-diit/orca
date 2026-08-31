import { pathToFileURL } from 'node:url'
import { deployGitHubOidcArtifactApi } from './deploy-github-oidc-artifact-api.mjs'

export async function deployStagingArtifactApi(argv, overrides = {}) {
  const environmentIndex = argv.indexOf('--environment')
  if (environmentIndex === -1 || argv[environmentIndex + 1] !== 'staging') {
    throw new Error('GitHub smoke identity deployment is staging-only')
  }
  return deployGitHubOidcArtifactApi(argv, overrides)
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  deployStagingArtifactApi(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  })
}
