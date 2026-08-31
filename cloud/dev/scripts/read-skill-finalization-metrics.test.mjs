import assert from 'node:assert/strict'
import test from 'node:test'
import { readSkillFinalizationMetrics } from './read-skill-finalization-metrics.mjs'

test('reads bounded aggregate Cloud Run and database evidence', async () => {
  const events = []
  let queries = 0
  await readSkillFinalizationMetrics(
    [
      '--start-time',
      '2026-08-12T08:00:00.000Z',
      '--end-time',
      '2026-08-12T08:01:00.000Z'
    ],
    {
      accessToken: () => 'bounded-access-token-value',
      emit: (event) => events.push(event),
      fetch: async (url, init) => {
        queries += 1
        assert.equal(
          init.headers.authorization,
          'Bearer bounded-access-token-value'
        )
        assert.equal(url.hostname, 'monitoring.googleapis.com')
        const type = /metric\.type = "([^"]+)"/.exec(
          url.searchParams.get('filter')
        )?.[1]
        const ratio = type?.includes('utilization') ? 0.25 : 7
        return Response.json({
          timeSeries: [{ points: [{ value: { doubleValue: ratio } }] }]
        })
      }
    }
  )

  assert.equal(queries, 7)
  assert.equal(events[0].metrics.apiCpuP95Percent, 25)
  assert.equal(events[0].metrics.databaseCpuMaxPercent, 25)
  assert.equal(events[0].metrics.databaseConnectionsMax, 7)
  assert.deepEqual(events[0].interval, {
    startTime: '2026-08-12T07:59:00.000Z',
    endTime: '2026-08-12T08:02:00.000Z'
  })
})
