const apiBaseUrl = process.argv[2]?.replace(/\/$/, '')
const authToken = process.env.ORCA_CLOUD_AUTH_TOKEN
const expectedAuthBaseUrl = process.env.ORCA_EXPECTED_AUTH_BASE_URL?.replace(/\/$/, '')
const expectedShareClientId = process.env.ORCA_EXPECTED_SHARE_CLIENT_ID
const usercontentBaseUrl = process.env.ORCA_USERCONTENT_BASE_URL?.replace(/\/$/, '') ?? apiBaseUrl
const requestTimeoutMs = 15_000

if (!apiBaseUrl) {
  throw new Error('Usage: node dev/scripts/smoke-artifact-api.mjs <api-base-url>')
}

await expectOk('health', request(`${apiBaseUrl}/health`))

if (!authToken) {
  const uploadPage = await readText('upload page', `${apiBaseUrl}/`)
  assertIncludes(uploadPage, 'Sign in with Orca', 'upload page')
  if (expectedAuthBaseUrl) {
    assertIncludes(
      uploadPage,
      `const authBaseUrl = ${JSON.stringify(expectedAuthBaseUrl)}`,
      'upload auth URL'
    )
  }
  if (expectedShareClientId) {
    assertIncludes(
      uploadPage,
      `const clientId = ${JSON.stringify(expectedShareClientId)}`,
      'upload client id'
    )
  }
  await expectStatus(
    'trusted-origin user content',
    request(`${apiBaseUrl}/usercontent/not-a-real-artifact/artifact.html`),
    404
  )
  if (usercontentBaseUrl !== apiBaseUrl) {
    await expectStatus('user-content trusted route', request(`${usercontentBaseUrl}/`), 404)
  }
  await expectStatus('anonymous list', request(`${apiBaseUrl}/v1/artifacts`), 401)
  await expectStatus(
    'anonymous create',
    request(`${apiBaseUrl}/v1/artifacts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        content: '<h1>Anonymous smoke</h1>',
        contentType: 'text/html',
        fileName: 'anonymous-smoke.html'
      })
    }),
    401
  )
  console.log('Artifact public/auth boundary smoke passed')
  process.exit(0)
}

let slug
let editToken
let smokeError
try {
  const createResponse = await expectOk(
    'create artifact',
    request(`${apiBaseUrl}/v1/artifacts`, {
      method: 'POST',
      headers: writeHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({
        content: '<h1>Workflow smoke</h1>',
        contentType: 'text/html',
        fileName: 'workflow-smoke.html',
        title: 'Workflow Smoke'
      })
    })
  )
  const createResult = await createResponse.json()
  slug = requireString(createResult.artifact?.slug, 'artifact.slug')
  editToken = requireString(createResult.editToken, 'editToken')

  await expectOwnerList(slug, true)
  const viewerHtml = await readText('viewer', `${apiBaseUrl}/a/${slug}`)
  assertIncludes(viewerHtml, '<iframe', 'viewer iframe')
  assertIncludes(viewerHtml, 'Workflow Smoke', 'viewer title')

  const firstContentHtml = await readText(
    'usercontent',
    `${usercontentBaseUrl}/usercontent/${slug}/artifact.html`
  )
  assertIncludes(firstContentHtml, 'Workflow smoke', 'uploaded content')

  await expectOk(
    'update artifact',
    request(`${apiBaseUrl}/v1/artifacts/${slug}`, {
      method: 'PUT',
      headers: writeHeaders({
        'content-type': 'application/json',
        'x-orca-edit-token': editToken
      }),
      body: JSON.stringify({
        content: '<h1>Updated workflow smoke</h1>',
        contentType: 'text/html'
      })
    })
  )

  const updatedContentHtml = await readText(
    'updated usercontent',
    `${usercontentBaseUrl}/usercontent/${slug}/artifact.html`
  )
  assertIncludes(updatedContentHtml, 'Updated workflow smoke', 'updated content')
} catch (error) {
  smokeError = error
} finally {
  if (slug) {
    try {
      await expectOk(
        'delete artifact',
        request(`${apiBaseUrl}/v1/artifacts/${slug}`, {
          method: 'DELETE',
          headers: writeHeaders({})
        })
      )
    } catch (error) {
      if (!smokeError) smokeError = error
      else console.error(`Artifact cleanup also failed: ${String(error)}`)
    }
  }
}

if (smokeError) throw smokeError

await expectOwnerList(slug, false)
const deletedResponse = await request(`${apiBaseUrl}/a/${slug}`)
if (deletedResponse.status !== 404) {
  throw new Error(`delete verification expected 404, got ${deletedResponse.status}`)
}

console.log(`Artifact smoke passed for ${slug}`)

async function readText(label, url) {
  const response = await expectOk(label, request(url))
  return response.text()
}

async function expectOwnerList(slug, shouldInclude) {
  const response = await expectOk(
    shouldInclude ? 'owner list after create' : 'owner list after delete',
    request(`${apiBaseUrl}/v1/artifacts`, { headers: writeHeaders({}) })
  )
  const body = await response.json()
  const includesSlug =
    Array.isArray(body.artifacts) &&
    body.artifacts.some((item) => item?.artifact?.slug === slug)
  if (includesSlug !== shouldInclude) {
    throw new Error(`owner list ${shouldInclude ? 'did not include' : 'still included'} ${slug}`)
  }
}

function request(url, init = {}) {
  return fetch(url, { ...init, signal: AbortSignal.timeout(requestTimeoutMs) })
}

async function expectOk(label, responsePromise) {
  const response = await responsePromise
  if (!response.ok) {
    throw new Error(`${label} failed with ${response.status}: ${await response.text()}`)
  }
  return response
}

async function expectStatus(label, responsePromise, expectedStatus) {
  const response = await responsePromise
  if (response.status !== expectedStatus) {
    throw new Error(`${label} expected ${expectedStatus}, got ${response.status}: ${await response.text()}`)
  }
  await response.body?.cancel()
}

function requireString(value, label) {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`${label} missing from create response`)
  }
  return value
}

function writeHeaders(headers) {
  if (authToken) {
    return { ...headers, authorization: `Bearer ${authToken}` }
  }
  return headers
}

function assertIncludes(content, expected, label) {
  if (!content.includes(expected)) {
    throw new Error(`${label} did not include ${expected}`)
  }
}
