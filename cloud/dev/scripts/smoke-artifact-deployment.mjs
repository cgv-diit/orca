const REQUEST_TIMEOUT_MS = 15_000
const MISSING_ARTIFACT_SLUG = 'deployment-smoke-missing'

export async function smokeArtifactCandidate(config, fetchImpl = fetch, authToken) {
  const baseUrl = deploymentOrigin(config.candidateOrigin)
  const usercontentOrigin = deploymentOrigin(config.usercontentOrigin)
  const health = await expectJson(fetchImpl, 'candidate health', `${baseUrl}/health`, 200)
  assertEqual(health.ok, true, 'candidate health ok')
  assertEqual(health.service, 'orca-cloud-api', 'candidate health service')

  const root = await expectJson(fetchImpl, 'candidate root', `${baseUrl}/`, 200)
  assertEqual(root.ok, true, 'candidate root ok')
  assertEqual(root.service, 'orca-cloud-api', 'candidate root service')
  await expectAuthBoundary(fetchImpl, baseUrl, 'candidate')
  if (authToken) {
    await smokeAuthenticatedLifecycle(
      { apiOrigin: baseUrl, usercontentOrigin, viewerOrigin: baseUrl },
      fetchImpl,
      authToken,
      'candidate'
    )
  }
}

export async function smokeArtifactDomains(config, fetchImpl = fetch, authToken) {
  const apiOrigin = deploymentOrigin(config.apiOrigin)
  const shareOrigin = deploymentOrigin(config.shareOrigin)
  const usercontentOrigin = deploymentOrigin(config.usercontentOrigin)

  const health = await expectJson(fetchImpl, 'canonical API health', `${apiOrigin}/health`, 200)
  assertEqual(health.ok, true, 'canonical API health ok')
  assertEqual(health.service, 'orca-cloud-api', 'canonical API health service')
  await expectAuthBoundary(fetchImpl, apiOrigin, 'canonical API')

  const uploadPage = await expectText(fetchImpl, 'share upload page', `${shareOrigin}/`, 200)
  assertIncludes(uploadPage, 'Sign in with Orca', 'share upload page')
  assertIncludes(
    uploadPage,
    `const authBaseUrl = ${JSON.stringify(deploymentOrigin(config.authOrigin))}`,
    'share auth URL'
  )
  assertIncludes(
    uploadPage,
    `const clientId = ${JSON.stringify(config.shareClientId)}`,
    'share client id'
  )

  const missingPath = `/usercontent/${MISSING_ARTIFACT_SLUG}/artifact.html`
  await expectErrorCode(fetchImpl, 'isolated user content', `${usercontentOrigin}${missingPath}`, 404, 'artifact_not_found')
  await expectErrorCode(fetchImpl, 'API host boundary', `${apiOrigin}${missingPath}`, 404, 'not_found')
  await expectErrorCode(fetchImpl, 'user-content host boundary', `${usercontentOrigin}/health`, 404, 'not_found')
  if (authToken) {
    await smokeAuthenticatedLifecycle(
      { apiOrigin, usercontentOrigin, viewerOrigin: shareOrigin },
      fetchImpl,
      authToken,
      'canonical'
    )
  }
}

export function deploymentOrigin(value) {
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.pathname !== '/' || url.search || url.hash) {
    throw new Error(`deployment origin must be an HTTPS origin: ${value}`)
  }
  return url.origin
}

async function expectAuthBoundary(fetchImpl, origin, label) {
  const response = await request(fetchImpl, `${origin}/v1/artifacts`)
  const result = await readJson(response, `${label} anonymous list`)
  assertEqual(response.status, 401, `${label} anonymous list status`)
  assertEqual(result.code, 'invalid_access_token', `${label} anonymous list code`)

  const createResponse = await request(fetchImpl, `${origin}/v1/artifacts`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      content: '<h1>Anonymous deployment smoke</h1>',
      contentType: 'text/html',
      fileName: 'anonymous-deployment-smoke.html'
    })
  })
  const createResult = await readJson(createResponse, `${label} anonymous create`)
  assertEqual(createResponse.status, 401, `${label} anonymous create status`)
  assertEqual(createResult.code, 'invalid_access_token', `${label} anonymous create code`)
}

async function smokeAuthenticatedLifecycle(origins, fetchImpl, authToken, label) {
  let slug
  let smokeError
  try {
    const created = await expectJson(
      fetchImpl,
      `${label} authenticated create`,
      `${origins.apiOrigin}/v1/artifacts`,
      201,
      {
        method: 'POST',
        headers: authHeaders(authToken, { 'content-type': 'application/json' }),
        body: JSON.stringify({
          content: '<h1>Authenticated deployment smoke</h1>',
          contentType: 'text/html',
          fileName: 'authenticated-deployment-smoke.html',
          title: 'Authenticated Deployment Smoke'
        })
      }
    )
    slug = requireString(created.artifact?.slug, `${label} artifact slug`)
    const editToken = requireString(created.editToken, `${label} edit token`)
    await expectOwnerList(origins.apiOrigin, fetchImpl, authToken, slug, true, label)

    const viewer = await expectText(
      fetchImpl,
      `${label} viewer`,
      `${origins.viewerOrigin}/a/${encodeURIComponent(slug)}`,
      200
    )
    assertIncludes(viewer, '<iframe', `${label} viewer`)
    const contentUrl = `${origins.usercontentOrigin}/usercontent/${encodeURIComponent(slug)}/artifact.html`
    assertIncludes(
      await expectText(fetchImpl, `${label} user content`, contentUrl, 200),
      'Authenticated deployment smoke',
      `${label} user content`
    )

    await expectJson(
      fetchImpl,
      `${label} authenticated update`,
      `${origins.apiOrigin}/v1/artifacts/${encodeURIComponent(slug)}`,
      200,
      {
        method: 'PUT',
        headers: authHeaders(authToken, {
          'content-type': 'application/json',
          'x-orca-edit-token': editToken
        }),
        body: JSON.stringify({
          content: '<h1>Updated authenticated deployment smoke</h1>',
          contentType: 'text/html'
        })
      }
    )
    assertIncludes(
      await expectText(fetchImpl, `${label} updated user content`, contentUrl, 200),
      'Updated authenticated deployment smoke',
      `${label} updated user content`
    )
  } catch (error) {
    smokeError = error
  } finally {
    if (slug) {
      try {
        await expectOk(
          fetchImpl,
          `${label} authenticated cleanup`,
          `${origins.apiOrigin}/v1/artifacts/${encodeURIComponent(slug)}`,
          { method: 'DELETE', headers: authHeaders(authToken) }
        )
      } catch (cleanupError) {
        smokeError = smokeError
          ? new AggregateError([smokeError, cleanupError], `${label} smoke and cleanup failed`)
          : cleanupError
      }
    }
  }
  if (smokeError) throw smokeError

  await expectOwnerList(origins.apiOrigin, fetchImpl, authToken, slug, false, label)
  const deletedViewer = await request(
    fetchImpl,
    `${origins.viewerOrigin}/a/${encodeURIComponent(slug)}`
  )
  assertEqual(deletedViewer.status, 404, `${label} deleted viewer status`)
  await deletedViewer.body?.cancel()
}

async function expectOwnerList(origin, fetchImpl, authToken, slug, shouldInclude, label) {
  const result = await expectJson(
    fetchImpl,
    `${label} owner list`,
    `${origin}/v1/artifacts`,
    200,
    { headers: authHeaders(authToken) }
  )
  const includesSlug =
    Array.isArray(result.artifacts) &&
    result.artifacts.some((entry) => entry?.artifact?.slug === slug)
  assertEqual(includesSlug, shouldInclude, `${label} owner list membership`)
}

function authHeaders(authToken, headers = {}) {
  return { ...headers, authorization: `Bearer ${authToken}` }
}

async function expectErrorCode(fetchImpl, label, url, status, code) {
  const response = await request(fetchImpl, url)
  const result = await readJson(response, label)
  assertEqual(response.status, status, `${label} status`)
  assertEqual(result.code, code, `${label} code`)
}

async function expectJson(fetchImpl, label, url, status, init) {
  const response = await request(fetchImpl, url, init)
  assertEqual(response.status, status, `${label} status`)
  return readJson(response, label)
}

async function expectOk(fetchImpl, label, url, init) {
  const response = await request(fetchImpl, url, init)
  if (!response.ok) throw new Error(`${label} failed with ${response.status}`)
  await response.body?.cancel()
}

async function expectText(fetchImpl, label, url, status) {
  const response = await request(fetchImpl, url)
  assertEqual(response.status, status, `${label} status`)
  return response.text()
}

function request(fetchImpl, url, init = {}) {
  return fetchImpl(url, {
    ...init,
    redirect: 'error',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  })
}

async function readJson(response, label) {
  try {
    return await response.json()
  } catch {
    throw new Error(`${label} did not return JSON`)
  }
}

function assertEqual(actual, expected, label) {
  if (actual !== expected) throw new Error(`${label} expected ${expected}, got ${actual}`)
}

function assertIncludes(content, expected, label) {
  if (!content.includes(expected)) throw new Error(`${label} did not include ${expected}`)
}

function requireString(value, label) {
  if (typeof value !== 'string' || !value) throw new Error(`${label} is missing`)
  return value
}
