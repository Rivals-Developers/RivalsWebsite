#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { annotate, inspectMigration, writeSummary } from './check-migrations.mjs'

export const LEDGER_SCHEMA = 'supabase_migrations'
export const LEDGER_TABLE = `${LEDGER_SCHEMA}.applied_files`

const SAFE_FILENAME_PATTERN = /^[A-Za-z0-9._-]+\.sql$/
const SAFE_SHA256_PATTERN = /^[0-9a-f]{64}$/

export function sha256Hex(content) {
  return createHash('sha256').update(content, 'utf8').digest('hex')
}

export function dbUrlToPgEnv(dbUrl) {
  let parsed, user, password, dbName
  try {
    parsed = new URL(dbUrl)
    user = decodeURIComponent(parsed.username)
    password = decodeURIComponent(parsed.password)
    dbName = decodeURIComponent(parsed.pathname.replace(/^\//, ''))
  } catch {
    throw new Error('Invalid SUPABASE_DB_URL. Percent-encode special characters in credentials.')
  }
  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error('SUPABASE_DB_URL must use postgres:// or postgresql://')
  }
  const env = {}
  if (parsed.hostname) env.PGHOST = parsed.hostname.replace(/^\[|\]$/g, '')
  if (parsed.port) env.PGPORT = parsed.port
  if (user) env.PGUSER = user
  if (password) env.PGPASSWORD = password
  if (dbName) env.PGDATABASE = dbName
  const sslmode = parsed.searchParams.get('sslmode')
  env.PGSSLMODE = sslmode || 'require'
  const root = parsed.searchParams.get('sslrootcert')
  if (root) env.PGSSLROOTCERT = root
  return env
}

export function listLocalMigrations(dir) {
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((filename) => {
      if (!SAFE_FILENAME_PATTERN.test(filename)) {
        throw new Error(`Unsafe migration filename: ${filename}`)
      }
      const fullPath = join(dir, filename)
      const content = readFileSync(fullPath, 'utf8')
      return {
        filename,
        fullPath,
        content,
        sha256: sha256Hex(content),
      }
    })
}

export function loadLegacyNames() {
  const path = fileURLToPath(new URL('./legacy-migrations.txt', import.meta.url))
  return new Set(readFileSync(path, 'utf8').split('\n').filter(Boolean))
}

export function selectBaselineFiles(localFiles, legacyNames) {
  // Baseline only the frozen pre-automation snapshot (scripts/legacy-migrations.txt).
  // Anything else, including a hand-named file merged later, stays pending so
  // baseline never marks an unrun migration as applied.
  return localFiles.filter((file) => legacyNames.has(file.filename))
}

export function computePendingMigrations(localFiles, appliedMap) {
  const pending = []
  const skipped = []
  const drifted = []

  for (const file of localFiles) {
    const recordedSha = appliedMap.get(file.filename)
    if (recordedSha === undefined) {
      pending.push(file)
    } else {
      skipped.push(file)
      if (recordedSha !== file.sha256) {
        drifted.push({
          filename: file.filename,
          recordedSha,
          localSha: file.sha256,
        })
      }
    }
  }

  return { pending, skipped, drifted }
}

function sqlLiteral(value, pattern, label) {
  if (!pattern.test(value)) {
    throw new Error(`Invalid ${label}: ${value}`)
  }
  return `'${value}'`
}

export function buildLedgerInitSql() {
  return [
    `CREATE SCHEMA IF NOT EXISTS ${LEDGER_SCHEMA};`,
    `CREATE TABLE IF NOT EXISTS ${LEDGER_TABLE} (`,
    `  filename text PRIMARY KEY,`,
    `  sha256 text NOT NULL,`,
    `  applied_at timestamptz NOT NULL DEFAULT now()`,
    `);`,
  ].join('\n')
}

export function buildBaselineSql(localFiles, legacyNames) {
  const legacyFiles = selectBaselineFiles(localFiles, legacyNames)
  const lines = ['BEGIN;', buildLedgerInitSql()]
  for (const file of legacyFiles) {
    const nameSql = sqlLiteral(file.filename, SAFE_FILENAME_PATTERN, 'filename')
    const shaSql = sqlLiteral(file.sha256, SAFE_SHA256_PATTERN, 'sha256')
    lines.push(
      `INSERT INTO ${LEDGER_TABLE} (filename, sha256) VALUES (${nameSql}, ${shaSql}) ON CONFLICT (filename) DO NOTHING;`
    )
  }
  lines.push('COMMIT;')
  return `${lines.join('\n')}\n`
}

// No ON CONFLICT: if another run already recorded this file, fail so the transaction rolls back.
export function buildRecordAppliedSql(file) {
  const nameSql = sqlLiteral(file.filename, SAFE_FILENAME_PATTERN, 'filename')
  const shaSql = sqlLiteral(file.sha256, SAFE_SHA256_PATTERN, 'sha256')
  return `INSERT INTO ${LEDGER_TABLE} (filename, sha256) VALUES (${nameSql}, ${shaSql});\n`
}

// Fail fast instead of queueing every prod query behind a migration waiting on a lock.
const LOCK_TIMEOUT_SQL = `SET lock_timeout = '5s';\n`

export function buildAtomicApplySql(file) {
  return `BEGIN;\n${LOCK_TIMEOUT_SQL}${file.content}\n;\n${buildRecordAppliedSql(file)}COMMIT;\n`
}

function runPsql(pgEnv, sql, { query = false } = {}) {
  const args = ['-v', 'ON_ERROR_STOP=1', '-X']
  const env = { ...process.env, ...pgEnv }
  try {
    if (query) {
      args.push('-t', '-A', '-F', '\t', '-c', sql)
      return execFileSync('psql', args, { encoding: 'utf8', env })
    }
    return execFileSync('psql', args, {
      input: sql,
      encoding: 'utf8',
      env,
      stdio: ['pipe', 'inherit', 'inherit'],
    })
  } catch (err) {
    // Re-throw without command/env details so credentials never leak in error output.
    const status = typeof err?.status === 'number' ? err.status : 1
    // eslint-disable-next-line preserve-caught-error -- the cause holds the command and env
    throw new Error(`psql exited with status ${status}`)
  }
}

function ledgerExists(pgEnv) {
  const result = runPsql(pgEnv, `SELECT to_regclass('${LEDGER_TABLE}') IS NOT NULL;`, {
    query: true,
  }).trim()
  return result === 't'
}

function fetchAppliedMap(pgEnv) {
  const output = runPsql(pgEnv, `SELECT filename, sha256 FROM ${LEDGER_TABLE} ORDER BY filename;`, {
    query: true,
  })
  const map = new Map()
  for (const line of output.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const [filename, sha256] = trimmed.split('\t')
    if (filename) map.set(filename, sha256 ?? '')
  }
  return map
}

function parseArgs(argv) {
  let mode = 'dry-run'
  let dir = 'supabase/migrations'

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--mode') {
      mode = argv[++i]
      if (!['dry-run', 'apply', 'baseline'].includes(mode)) {
        throw new Error(`Invalid --mode "${mode}". Expected dry-run, apply, or baseline.`)
      }
    } else if (arg === '--dir') {
      dir = argv[++i]
      if (!dir) throw new Error('--dir requires a directory path')
    } else {
      throw new Error(`Unknown option: ${arg}`)
    }
  }

  return { mode, dir }
}

function main() {
  const { mode, dir } = parseArgs(process.argv.slice(2))
  const dbUrl = process.env.SUPABASE_DB_URL?.trim()
  if (!dbUrl) {
    console.error(
      'Missing SUPABASE_DB_URL environment variable. Set it to your Supabase Session Pooler connection string.'
    )
    process.exit(1)
  }

  const pgEnv = dbUrlToPgEnv(dbUrl)
  if (
    mode !== 'dry-run' &&
    process.env.GITHUB_ACTIONS !== 'true' &&
    !['127.0.0.1', 'localhost', '::1'].includes(pgEnv.PGHOST)
  )
    throw new Error(
      `Refusing to ${mode} on a remote database from this machine. Merge to main and the "Supabase Migrations Deploy" workflow applies it.`
    )
  const localFiles = listLocalMigrations(dir)
  const summary = [`### Supabase Migrations (\`${mode}\`)`]

  if (mode === 'baseline') {
    const legacyNames = loadLegacyNames()
    const legacyFiles = selectBaselineFiles(localFiles, legacyNames)
    const remaining = localFiles.length - legacyFiles.length
    const before = ledgerExists(pgEnv) ? fetchAppliedMap(pgEnv).size : 0
    runPsql(pgEnv, buildBaselineSql(localFiles, legacyNames))
    const after = fetchAppliedMap(pgEnv).size
    const added = after - before
    const msg = `Baselined ${added} legacy migration(s) (${after} total recorded in ${LEDGER_TABLE}; ${remaining} non-legacy migration(s) left pending). No migration SQL was executed.`
    console.log(msg)
    summary.push(msg)
    writeSummary(summary)
    return
  }

  if (!ledgerExists(pgEnv)) {
    const msg = [
      `Ledger table ${LEDGER_TABLE} does not exist yet.`,
      `Refusing to run "${mode}" so historical migrations are not replayed against an existing database.`,
      `Run the one-time baseline first (GitHub Actions -> "Supabase Migrations Deploy" -> Run workflow -> mode: baseline).`,
    ].join('\n')
    console.error(msg)
    summary.push(msg)
    writeSummary(summary)
    process.exit(1)
  }

  const appliedMap = fetchAppliedMap(pgEnv)
  const { pending, skipped, drifted } = computePendingMigrations(localFiles, appliedMap)

  for (const item of drifted) {
    console.warn(
      annotate(
        'warning',
        `Already-applied migration "${item.filename}" differs from recorded checksum (skipping).`
      )
    )
  }

  if (pending.length === 0) {
    const msg = `No pending migrations (${skipped.length} already applied).`
    console.log(msg)
    summary.push(msg)
    writeSummary(summary)
    return
  }

  const plan = pending.map((file) => {
    const inspection = inspectMigration(file.filename, file.content)
    for (const warning of inspection.warnings) console.warn(annotate('warning', warning))
    if (inspection.errors.length) throw new Error(inspection.errors.join('\n'))
    return { file, concurrent: inspection.concurrent }
  })

  if (mode === 'dry-run') {
    console.log(`Pending migrations (${pending.length}):`)
    summary.push(`Pending migrations (**${pending.length}**):`)
    for (const file of pending) {
      console.log(`  - ${file.filename}`)
      summary.push(`- \`${file.filename}\``)
    }
    writeSummary(summary)
    return
  }

  console.log(`Applying ${pending.length} pending migration(s)...`)
  summary.push(`Applied **${pending.length}** migration(s):`)

  for (const { file, concurrent } of plan) {
    console.log(`\n--> Applying ${file.filename}`)
    if (concurrent) {
      runPsql(pgEnv, LOCK_TIMEOUT_SQL + file.content)
      runPsql(pgEnv, buildRecordAppliedSql(file))
    } else {
      runPsql(pgEnv, buildAtomicApplySql(file))
    }
    console.log(`    Applied ${file.filename}`)
    summary.push(`- \`${file.filename}\``)
  }

  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, 'applied=true\n')
  console.log(`\nDone. Applied ${pending.length} migration(s) (${skipped.length} already applied).`)
  writeSummary(summary)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  main()
}
