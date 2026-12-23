import assert from 'node:assert/strict'
import test from 'node:test'
import { sandboxEnv } from './sandbox.mjs'

const status = {
  API_URL: 'http://127.0.0.1:54321',
  DB_URL: 'postgresql://postgres:postgres@127.0.0.1:54322/postgres',
  ANON_KEY: 'anon',
  SERVICE_ROLE_KEY: 'service',
}

test('production values from .env files and the shell never reach the sandbox', () => {
  const env = sandboxEnv(
    status,
    ['SUPABASE_URL', 'DISCORD_BOT_TOKEN', 'SOME_FUTURE_SECRET', 'HENRIKDEV_API_KEY'],
    ['DISCORD_WEBHOOK_PROD', 'WEBHOOK_RESULTS', 'PATH']
  )
  assert.equal(env.SUPABASE_URL, status.API_URL)
  assert.equal(env.DISCORD_BOT_TOKEN, '')
  assert.equal(env.SOME_FUTURE_SECRET, '')
  assert.equal(env.DISCORD_WEBHOOK_PROD, '')
  assert.equal(env.WEBHOOK_RESULTS, '')
  assert.equal(env.DISCORD_DRY_RUN, 'true')
  // Left alone, so the developer's own value applies.
  assert.ok(!('HENRIKDEV_API_KEY' in env))
  assert.ok(!('PATH' in env))
})

test('accepts IPv6 loopback URLs', () => {
  const env = sandboxEnv(
    {
      ...status,
      API_URL: 'http://[::1]:54321',
      DB_URL: 'postgresql://postgres:postgres@[::1]:54322/postgres',
    },
    []
  )
  assert.equal(env.SUPABASE_URL, 'http://[::1]:54321')
})

test('refuses a Supabase that is not on this machine', () => {
  assert.throws(
    () => sandboxEnv({ ...status, API_URL: 'https://abc.supabase.co' }, []),
    /not on this machine/
  )
})
