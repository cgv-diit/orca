import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

const PROJECT = 'onorca-cloud-staging'
const API_SERVICE = 'orca-cloud-api-staging'
const DATABASE_ID = 'onorca-cloud-staging:orca-cloud-staging-auth-db'

const METRICS = [
  {
    name: 'requestLatencyP95Ms',
    type: 'run.googleapis.com/request_latencies',
    resourceFilter: `resource.labels.service_name = "${API_SERVICE}"`,
    aligner: 'ALIGN_PERCENTILE_95',
    scale: 1
  },
  {
    name: 'apiCpuP95Percent',
    type: 'run.googleapis.com/container/cpu/utilizations',
    resourceFilter: `resource.labels.service_name = "${API_SERVICE}"`,
    aligner: 'ALIGN_PERCENTILE_95',
    scale: 100
  },
  {
    name: 'apiMemoryP95Percent',
    type: 'run.googleapis.com/container/memory/utilizations',
    resourceFilter: `resource.labels.service_name = "${API_SERVICE}"`,
    aligner: 'ALIGN_PERCENTILE_95',
    scale: 100
  },
  {
    name: 'apiInstancesMax',
    type: 'run.googleapis.com/container/instance_count',
    resourceFilter: `resource.labels.service_name = "${API_SERVICE}"`,
    aligner: 'ALIGN_MAX',
    scale: 1
  },
  {
    name: 'databaseCpuMaxPercent',
    type: 'cloudsql.googleapis.com/database/cpu/utilization',
    resourceFilter: `resource.labels.database_id = "${DATABASE_ID}"`,
    aligner: 'ALIGN_MAX',
    scale: 100
  },
  {
    name: 'databaseMemoryMaxPercent',
    type: 'cloudsql.googleapis.com/database/memory/utilization',
    resourceFilter: `resource.labels.database_id = "${DATABASE_ID}"`,
    aligner: 'ALIGN_MAX',
    scale: 100
  },
  {
    name: 'databaseConnectionsMax',
    type: 'cloudsql.googleapis.com/database/postgresql/num_backends',
    resourceFilter: `resource.labels.database_id = "${DATABASE_ID}"`,
    aligner: 'ALIGN_MAX',
    scale: 1
  }
]

function parseArguments(argv) {
  const values = new Map()
  for (let index = 0; index < argv.length; index += 2) {
    const name = argv[index]
    const value = argv[index + 1]
    if (!name?.startsWith('--') || !value || value.startsWith('--')) {
      throw new Error('invalid skill metric argument')
    }
    const key = name.slice(2)
    if (values.has(key)) throw new Error('duplicate skill metric argument')
    values.set(key, value)
  }
  if (
    values.size !== 2 ||
    !values.has('start-time') ||
    !values.has('end-time')
  ) {
    throw new Error('expected metric start and end times')
  }
  const start = new Date(values.get('start-time'))
  const end = new Date(values.get('end-time'))
  if (
    !Number.isFinite(start.valueOf()) ||
    !Number.isFinite(end.valueOf()) ||
    start >= end ||
    end.valueOf() - start.valueOf() > 15 * 60_000
  ) {
    throw new Error('invalid skill metric interval')
  }
  return {
    startTime: new Date(start.valueOf() - 60_000).toISOString(),
    endTime: new Date(end.valueOf() + 60_000).toISOString()
  }
}

function defaultAccessToken() {
  const result = spawnSync('gcloud', ['auth', 'print-access-token'], {
    encoding: 'utf8',
    timeout: 30_000
  })
  const token = result.stdout.trim()
  if (result.status !== 0 || !/^[A-Za-z0-9._-]{20,4096}$/.test(token)) {
    throw new Error('skill metric credential unavailable')
  }
  return token
}

function pointNumber(point) {
  const value = point?.value
  if (typeof value?.doubleValue === 'number') return value.doubleValue
  if (typeof value?.int64Value === 'string') return Number(value.int64Value)
  return null
}

async function readMetric(config, metric, fetchImpl, accessToken) {
  const url = new URL(
    `https://monitoring.googleapis.com/v3/projects/${PROJECT}/timeSeries`
  )
  url.searchParams.set(
    'filter',
    `metric.type = "${metric.type}" AND ${metric.resourceFilter}`
  )
  url.searchParams.set('interval.startTime', config.startTime)
  url.searchParams.set('interval.endTime', config.endTime)
  url.searchParams.set('aggregation.alignmentPeriod', '60s')
  url.searchParams.set('aggregation.perSeriesAligner', metric.aligner)
  url.searchParams.set('aggregation.crossSeriesReducer', 'REDUCE_MAX')
  url.searchParams.set('view', 'FULL')
  const response = await fetchImpl(url, {
    headers: { authorization: `Bearer ${accessToken}` },
    redirect: 'error',
    signal: AbortSignal.timeout(30_000)
  })
  const body = await response.json().catch(() => null)
  if (!response.ok) {
    throw new Error(`skill metric query failed with ${response.status}`)
  }
  const values = (body?.timeSeries ?? [])
    .flatMap((series) => series.points ?? [])
    .map(pointNumber)
    .filter((value) => Number.isFinite(value))
  if (values.length === 0) return null
  return Math.round(Math.max(...values) * metric.scale * 100) / 100
}

export async function readSkillFinalizationMetrics(argv, overrides = {}) {
  const config = parseArguments(argv)
  const accessToken = (overrides.accessToken ?? defaultAccessToken)()
  const fetchImpl = overrides.fetch ?? fetch
  const wait =
    overrides.wait ??
    ((milliseconds) =>
      new Promise((resolve) => setTimeout(resolve, milliseconds)))
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const entries = await Promise.all(
      METRICS.map(async (metric) => [
        metric.name,
        await readMetric(config, metric, fetchImpl, accessToken)
      ])
    )
    if (entries.every(([, value]) => value !== null)) {
      const event = {
        event: 'skill_finalization_metrics_complete',
        interval: config,
        metrics: Object.fromEntries(entries)
      }
      ;(
        overrides.emit ??
        ((value) => process.stdout.write(`${JSON.stringify(value)}\n`))
      )(event)
      return event
    }
    if (attempt < 7) await wait(15_000)
  }
  throw new Error('skill finalization metrics did not arrive in time')
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  readSkillFinalizationMetrics(process.argv.slice(2)).catch((error) => {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`
    )
    process.exitCode = 1
  })
}
