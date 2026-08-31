import { randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { requestGitHubSmokeTokens } from './github-smoke-token.mjs'
import {
  beginSkillUpload,
  uploadSkillArchive,
  workflowSkillBundleFixture
} from './smoke-skill-deployment.mjs'

const REQUESTS = 12
const REQUEST_TIMEOUT_MS = 120_000
const SKILLS_PER_BUNDLE = 30
const BODY_BYTES_PER_SKILL = 128 * 1024

function parseArguments(argv) {
  const values = new Map()
  for (let index = 0; index < argv.length; index += 2) {
    const name = argv[index]
    const value = argv[index + 1]
    if (!name?.startsWith('--') || !value || value.startsWith('--')) {
      throw new Error('invalid skill finalization load argument')
    }
    const key = name.slice(2)
    if (values.has(key))
      throw new Error('duplicate skill finalization load argument')
    values.set(key, value)
  }
  if (
    (values.size !== 2 && values.size !== 3) ||
    !values.has('api-origin') ||
    !values.has('auth-origin') ||
    (values.has('cleanup-suffix') &&
      !/^[a-f0-9]{12}$/.test(values.get('cleanup-suffix')))
  ) {
    throw new Error('expected API and Auth origins with optional cleanup suffix')
  }
  return {
    apiOrigin: canonicalOrigin(values.get('api-origin')),
    authOrigin: canonicalOrigin(values.get('auth-origin')),
    ...(values.has('cleanup-suffix')
      ? { cleanupSuffix: values.get('cleanup-suffix') }
      : {})
  }
}

function canonicalOrigin(value) {
  const url = new URL(value)
  if (
    url.protocol !== 'https:' ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  ) {
    throw new Error('skill finalization load origin must be canonical HTTPS')
  }
  return url.origin
}

function percentile(values, ratio) {
  const ordered = [...values].sort((left, right) => left - right)
  return ordered[Math.max(0, Math.ceil(ordered.length * ratio) - 1)]
}

async function finalize(config, preparation, fetchImpl) {
  const startedAt = Date.now()
  const response = await fetchImpl(
    `${config.apiOrigin}/v1/skill-packages/uploads/${preparation.uploadId}/finalize`,
    {
      method: 'POST',
      headers: {
        authorization: `Bearer ${preparation.token}`,
        'content-type': 'application/json'
      },
      body: JSON.stringify({ releaseNotes: 'Bounded finalization load gate' }),
      redirect: 'error',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    }
  )
  const elapsedMs = Date.now() - startedAt
  const body = await response.json().catch(() => null)
  if (
    response.status !== 201 &&
    !(response.status === 503 && body?.code === 'skill_finalize_busy')
  ) {
    throw new Error(`unexpected finalization load response ${response.status}`)
  }
  if (
    response.status === 201 &&
    (body?.version?.versionId !== preparation.fixture.manifest.versionId ||
      body?.version?.archiveSha256 !== preparation.fixture.archiveSha256)
  ) {
    throw new Error('finalization load response identity mismatch')
  }
  return { status: response.status, elapsedMs }
}

async function deletePackage(config, preparation, fetchImpl) {
  const response = await fetchImpl(
    `${config.apiOrigin}/v1/skill-packages/${preparation.fixture.manifest.packageId}`,
    {
      method: 'DELETE',
      headers: { authorization: `Bearer ${preparation.token}` },
      redirect: 'error',
      signal: AbortSignal.timeout(30_000)
    }
  )
  if (![204, 404].includes(response.status)) {
    throw new Error(`finalization load cleanup failed with ${response.status}`)
  }
  await response.body?.cancel()
  return response.status
}

async function settleBusy(config, preparation, fetchImpl, wait) {
  for (let attempt = 1; attempt < 6; attempt += 1) {
    await wait(1_000 * attempt)
    const result = await finalize(config, preparation, fetchImpl)
    if (result.status === 201) return
  }
  throw new Error('finalization load retry budget exhausted')
}

function aggregateFailures(message, failures) {
  if (failures.length === 0) return null
  if (failures.length === 1) return failures[0]
  return new AggregateError(failures, message)
}

async function cleanupPreparations(
  config,
  preparations,
  fetchImpl,
  wait,
  finalizePending
) {
  const settled = await Promise.allSettled(
    preparations.map(async (preparation) => {
      let finalizationError
      if (finalizePending) {
        try {
          const result = await finalize(config, preparation, fetchImpl)
          if (result.status === 503) {
            await settleBusy(config, preparation, fetchImpl, wait)
          }
        } catch (error) {
          finalizationError = error
        }
      }
      try {
        await deletePackage(config, preparation, fetchImpl)
      } catch (error) {
        if (finalizationError) {
          throw new AggregateError(
            [finalizationError, error],
            'finalization load preparation cleanup failed'
          )
        }
        throw error
      }
      if (finalizationError) throw finalizationError
    })
  )
  const failures = settled
    .filter((result) => result.status === 'rejected')
    .map((result) => result.reason)
  const failure = aggregateFailures(
    'finalization load cleanup failed',
    failures
  )
  if (failure) throw failure
}

export async function runSkillFinalizationLoad(argv, overrides = {}) {
  const config = parseArguments(argv)
  const fetchImpl = overrides.fetch ?? fetch
  const fixtureFactory = overrides.fixtureFactory ?? workflowSkillBundleFixture
  const requestTokens = overrides.requestTokens ?? requestGitHubSmokeTokens
  const wait =
    overrides.wait ??
    ((milliseconds) =>
      new Promise((resolve) => setTimeout(resolve, milliseconds)))
  const emit =
    overrides.emit ??
    ((event) => process.stdout.write(`${JSON.stringify(event)}\n`))
  const tokens = await requestTokens(config.authOrigin)
  const principals = [tokens.owner, tokens.recipient, tokens.outsider]
  if (config.cleanupSuffix) {
    const statuses = await Promise.all(
      Array.from({ length: REQUESTS }, (_value, index) =>
        deletePackage(
          config,
          {
            fixture: {
              manifest: {
                packageId: `loadpkg_${config.cleanupSuffix}_${index}`
              }
            },
            token: principals[index % principals.length].accessToken
          },
          fetchImpl
        )
      )
    )
    emit({
      event: 'skill_finalization_load_cleanup_complete',
      requests: statuses.length,
      deleted: statuses.filter((status) => status === 204).length,
      unavailable: statuses.filter((status) => status === 404).length
    })
    return
  }
  const suffix = (overrides.randomUUID ?? randomUUID)()
    .replaceAll('-', '')
    .slice(0, 12)
  const preparations = []
  try {
    for (let index = 0; index < REQUESTS; index += 1) {
      const fixture = fixtureFactory({
        packageId: `loadpkg_${suffix}_${index}`,
        versionId: `loadv1_${suffix}_${index}`,
        name: `workflow-load-${suffix}-${index}`,
        revision: 1,
        skillCount: SKILLS_PER_BUNDLE,
        bodyBytesPerSkill: BODY_BYTES_PER_SKILL
      })
      const token = principals[index % principals.length].accessToken
      const upload = await beginSkillUpload(
        config.apiOrigin,
        fetchImpl,
        token,
        fixture,
        `load_upload_${suffix}_${index}`
      )
      await uploadSkillArchive(fetchImpl, fixture, upload.policy)
      preparations.push({ fixture, token, uploadId: upload.id })
    }
  } catch (error) {
    try {
      await cleanupPreparations(
        config,
        preparations,
        fetchImpl,
        wait,
        true
      )
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        'finalization load preparation and cleanup failed'
      )
    }
    throw error
  }
  const startedAt = new Date().toISOString()
  let results
  let loadError
  try {
    const settled = await Promise.allSettled(
      preparations.map((preparation) =>
        finalize(config, preparation, fetchImpl)
      )
    )
    const failure = settled.find((result) => result.status === 'rejected')
    if (failure) throw failure.reason
    results = settled.map((result) => result.value)
    const retries = await Promise.allSettled(
      preparations.map((preparation, index) =>
        results[index].status === 503
          ? settleBusy(config, preparation, fetchImpl, wait)
          : undefined
      )
    )
    const retryFailures = retries
      .filter((result) => result.status === 'rejected')
      .map((result) => result.reason)
    const retryFailure = aggregateFailures(
      'finalization load retries failed',
      retryFailures
    )
    if (retryFailure) throw retryFailure
  } catch (error) {
    loadError = error
  }
  try {
    await cleanupPreparations(config, preparations, fetchImpl, wait, false)
  } catch (cleanupError) {
    if (loadError) {
      throw new AggregateError(
        [loadError, cleanupError],
        'finalization load and cleanup failed'
      )
    }
    throw cleanupError
  }
  if (loadError) throw loadError
  const latencies = results.map((result) => result.elapsedMs)
  const succeeded = results.filter((result) => result.status === 201).length
  const saturated = results.length - succeeded
  emit({
    event: 'skill_finalization_load_complete',
    requests: results.length,
    skillsPerBundle: SKILLS_PER_BUNDLE,
    extractedBytesPerBundle:
      preparations[0].fixture.extractedBytes ??
      SKILLS_PER_BUNDLE * BODY_BYTES_PER_SKILL,
    succeeded,
    saturated,
    latencyMs: {
      p50: percentile(latencies, 0.5),
      p95: percentile(latencies, 0.95),
      max: Math.max(...latencies)
    },
    startedAt,
    completedAt: new Date().toISOString()
  })
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  runSkillFinalizationLoad(process.argv.slice(2)).catch((error) => {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`
    )
    process.exitCode = 1
  })
}
