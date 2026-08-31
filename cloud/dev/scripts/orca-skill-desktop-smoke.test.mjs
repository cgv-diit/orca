import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { runOrcaSkillDesktopSmoke } from './orca-skill-desktop-smoke.mjs'

test('runs the browser-free desktop journey with only the bounded owner token', async () => {
  const calls = []
  await runOrcaSkillDesktopSmoke(
    ['--orca-directory', './orca', '--auth-origin', 'https://auth-staging.onorca.dev'],
    {
      environment: {
        ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'runner-request-token',
        ACTIONS_ID_TOKEN_REQUEST_URL: 'https://actions.example.test/token',
        PATH: '/usr/bin'
      },
      requestTokens: async () => ({ owner: { accessToken: 'bounded-owner-token' } }),
      spawnProcess(command, args, options) {
        calls.push({ command, args, options })
        const child = new EventEmitter()
        queueMicrotask(() => child.emit('exit', 0, null))
        return child
      }
    }
  )

  assert.equal(calls.length, 1)
  assert.equal(calls[0].command, 'pnpm')
  assert.deepEqual(calls[0].args, [
    'run',
    'test:e2e',
    '--',
    'tests/e2e/staging-skill-sharing.spec.ts',
    '--workers=1'
  ])
  assert.equal(calls[0].options.env.ORCA_CLOUD_AUTH_TOKEN, 'bounded-owner-token')
  assert.equal(calls[0].options.env.ORCA_E2E_SKILL_STAGING, '1')
  assert.equal(calls[0].options.env.SKIP_BUILD, '1')
  assert.equal(calls[0].options.env.PATH, '/usr/bin')
  assert.equal(calls[0].options.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN, undefined)
  assert.equal(calls[0].options.env.ACTIONS_ID_TOKEN_REQUEST_URL, undefined)
})

test('fails when the desktop journey exits unsuccessfully', async () => {
  await assert.rejects(
    runOrcaSkillDesktopSmoke(
      ['--orca-directory', './orca', '--auth-origin', 'https://auth-staging.onorca.dev'],
      {
        requestTokens: async () => ({ owner: { accessToken: 'bounded-owner-token' } }),
        spawnProcess() {
          const child = new EventEmitter()
          queueMicrotask(() => child.emit('exit', 1, null))
          return child
        }
      }
    ),
    /desktop smoke failed/
  )
})
