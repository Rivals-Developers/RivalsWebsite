#!/usr/bin/env node
// A private copy of the site: local Supabase, invented data, and a dev server that can't reach
// production. `npm run sandbox` starts it, `npm run sandbox:reset` rebuilds its database.
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { parseEnv } from 'node:util'
import {
  computePendingMigrations,
  dbUrlToPgEnv,
  LEDGER_TABLE,
  listLocalMigrations,
} from './apply-migrations.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const SUPABASE_CLI = 'supabase@3.7.0'
// Vite reads all of these in dev, so all of them can carry a production value.
const ENV_FILES = ['.env', '.env.local', '.env.development', '.env.development.local']
// Keys a developer's own .env may pass through. Everything else in it is blanked.
const PASS_THROUGH = new Set([
  'PUBLIC_AUTH0_DOMAIN',
  'PUBLIC_AUTH0_CLIENT_ID',
  'AUTH0_CLIENT_SECRET',
  'HENRIKDEV_API_KEY',
  'HENRIKDEV_RATE_LIMIT',
])

// Supabase services the site never calls. Leaving them out saves about 4 GB of images.
const UNUSED = ['edge-runtime', 'logflare', 'mailpit', 'vector']
const STUDIO = ['studio', 'postgres-meta']

/** `--reset` and `--studio` are ours; everything else goes to Vite. */
export function parseArgs(argv) {
  return {
    reset: argv.includes('--reset'),
    exclude: argv.includes('--studio') ? UNUSED : [...UNUSED, ...STUDIO],
    viteArgs: argv.filter((arg) => arg !== '--reset' && arg !== '--studio'),
  }
}

/** Overrides for the dev server. Vite lets the process env, even an empty value, beat .env files. */
export function sandboxEnv(status, fileKeys, processKeys = []) {
  for (const key of ['API_URL', 'DB_URL', 'ANON_KEY', 'SERVICE_ROLE_KEY'])
    if (!status[key]) throw new Error(`supabase status did not report ${key}`)
  for (const key of ['API_URL', 'DB_URL'])
    if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(new URL(status[key]).hostname))
      throw new Error(`Refusing to run: ${key} is not on this machine`)

  const suspect = [
    ...fileKeys,
    ...processKeys.filter((key) => /^(DISCORD|WEBHOOK|LOCAL_SCRIM_TEST)_/.test(key)),
  ]
  return {
    ...Object.fromEntries(suspect.filter((key) => !PASS_THROUGH.has(key)).map((key) => [key, ''])),
    PUBLIC_SUPABASE_URL: status.API_URL,
    SUPABASE_URL: status.API_URL,
    PUBLIC_SUPABASE_ANON_KEY: status.ANON_KEY,
    SUPABASE_SERVICE_ROLE_KEY: status.SERVICE_ROLE_KEY,
    DATABASE_URL: status.DB_URL,
    AUTH_SESSION_SECRET: 'sandbox-only-session-secret-not-used-anywhere-else',
    CRON_SECRET: 'sandbox',
    DISCORD_DRY_RUN: 'true',
    SITE_URL: 'http://localhost:5173',
    SANDBOX: 'true',
  }
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: ROOT, stdio: 'inherit', ...options })
  if (result.error?.code === 'ENOENT') throw new Error(`${command} is not installed`)
  if (result.status !== 0) throw new Error(`${command} ${args[0]} failed`)
  return result.stdout
}

const supabase = (args, options) =>
  // Windows can only start npx through a shell.
  run('npx', ['--yes', SUPABASE_CLI, ...args], { shell: process.platform === 'win32', ...options })

function main() {
  const { reset, exclude, viteArgs } = parseArgs(process.argv.slice(2))

  for (const [tool, args] of [
    ['docker', ['info']],
    ['psql', ['--version']],
  ])
    if (spawnSync(tool, args, { stdio: 'ignore' }).status !== 0)
      throw new Error(`The sandbox needs ${tool}. Install it, or start it if it is stopped.`)

  supabase(['start', '--exclude', exclude.join(',')], { stdio: ['ignore', 'ignore', 'inherit'] })
  // --no-seed: supabase/sandbox/seed.sql needs the schema, which is loaded below.
  if (reset) supabase(['db', 'reset', '--local', '--no-seed'])

  const status = parseEnv(
    supabase(['status', '-o', 'env'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  )
  const files = ENV_FILES.map((name) => `${ROOT}/${name}`).filter((path) => existsSync(path))
  const env = {
    ...process.env,
    ...sandboxEnv(
      status,
      files.flatMap((path) => Object.keys(parseEnv(readFileSync(path, 'utf8')))),
      Object.keys(process.env)
    ),
  }

  const parsedDbUrl = new URL(status.DB_URL)
  parsedDbUrl.searchParams.set('sslmode', 'disable')
  const dbUrl = parsedDbUrl.toString()
  const pgEnv = { ...process.env, ...dbUrlToPgEnv(dbUrl), PGCLIENTENCODING: 'UTF8' }
  const query = (sql) =>
    run('psql', ['-XAtc', sql], {
      env: pgEnv,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'inherit'],
    })
      .trim()
      .split('\n')
      .filter(Boolean)
  const load = (file) =>
    run('psql', ['-Xq', '-1', '-v', 'ON_ERROR_STOP=1', '-f', `supabase/sandbox/${file}`], {
      env: pgEnv,
      stdio: ['ignore', 'ignore', 'inherit'],
    })
  const migrate = (mode) =>
    run(process.execPath, ['scripts/apply-migrations.mjs', '--mode', mode], {
      env: { ...process.env, SUPABASE_DB_URL: dbUrl },
    })

  const [state] = query(
    `select (to_regclass('public.profiles') is not null) || ' ' || (to_regclass('${LEDGER_TABLE}') is not null)`
  )
  if (state === 'true false')
    throw new Error(
      'The local database was not built by the sandbox, so it can not tell which migrations it has.\n' +
        'npm run sandbox:reset rebuilds it. That deletes everything in the local database and storage.'
    )
  if (state === 'false false') {
    load('schema.sql')
    migrate('baseline')
  }

  const applied = new Map(
    query(`select filename || ' ' || sha256 from ${LEDGER_TABLE}`).map((row) => row.split(' '))
  )
  const local = listLocalMigrations(`${ROOT}/supabase/migrations`)
  const names = new Set(local.map((file) => file.filename))
  const stale = [
    ...[...applied.keys()].filter((name) => !names.has(name)),
    ...computePendingMigrations(local, applied).drifted.map((file) => file.filename),
  ]

  migrate('apply')
  if (query('select count(*) from profiles')[0] === '0') load('seed.sql')

  if (stale.length)
    console.warn(
      `\nThe database has migrations that this branch lacks or has since edited:\n  ${stale.join('\n  ')}\n` +
        'Run npm run sandbox:reset to match this branch.'
    )
  console.log(
    `\nSign in as anyone: /auth/dev   Database: ${status.STUDIO_URL || `${status.DB_URL} (for Studio, stop Supabase, then run: npm run sandbox -- --studio)`}\n`
  )

  const vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'dev', ...viteArgs], {
    cwd: ROOT,
    env,
    stdio: 'inherit',
  })
  // Ctrl+C reaches Vite too; wait for it instead of leaving it behind.
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => vite.kill(signal))
  vite.on('exit', (code) => process.exit(code ?? 0))
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  try {
    main()
  } catch (err) {
    console.error(`\n${err.message}`)
    process.exit(1)
  }
}
