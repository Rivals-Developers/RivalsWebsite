#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { basename, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

export const NEW_MIGRATION_PATTERN = /^\d{14}_[a-z0-9_]+\.sql$/

const DESTRUCTIVE_PATTERNS = [
  { label: 'DROP TABLE', regex: /\bdrop\s+table\b/i },
  { label: 'DROP COLUMN', regex: /\bdrop\s+column\b/i },
  { label: 'DROP FUNCTION', regex: /\bdrop\s+function\b/i },
  { label: 'DROP VIEW', regex: /\bdrop\s+(?:materialized\s+)?view\b/i },
  { label: 'DROP POLICY', regex: /\bdrop\s+policy\b/i },
  { label: 'DROP CONSTRAINT', regex: /\bdrop\s+constraint\b/i },
  { label: 'DROP SCHEMA', regex: /\bdrop\s+schema\b/i },
  { label: 'TRUNCATE', regex: /\btruncate\b/i },
  { label: 'RENAME COLUMN', regex: /\brename\s+column\b/i },
  { label: 'RENAME TO', regex: /\brename\s+to\b/i },
  { label: 'ALTER COLUMN ... TYPE', regex: /\balter\s+column\s+\S+\s+(?:set\s+data\s+)?type\b/i },
  { label: 'SET NOT NULL', regex: /\bset\s+not\s+null\b/i },
]

export function parseNameStatus(output) {
  return output
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const parts = line.split('\t')
      return {
        status: parts[0],
        path: parts[1],
        newPath: parts[2] ?? null,
      }
    })
}

function scanSql(sql, mask) {
  const token =
    /--[^\r\n]*|\/\*|[eE]'(?:\\[\s\S]|''|[^'\\])*'|'(?:''|[^'])*'|"(?:""|[^"])*"|\$(?:[\p{L}_][\p{L}\p{N}_]*)?\$|[\p{L}_][\p{L}\p{N}_$]*|[\s\S]/guy
  let result = ''
  while (token.lastIndex < sql.length) {
    const start = token.lastIndex
    const [part] = token.exec(sql)
    if (part === '/*') {
      let depth = 1
      while (depth && token.lastIndex < sql.length) {
        const pair = sql.slice(token.lastIndex, token.lastIndex + 2)
        if (pair === '/*') depth++
        if (pair === '*/') depth--
        token.lastIndex += pair === '/*' || pair === '*/' ? 2 : 1
      }
      result += ' '
    } else if (part.startsWith('--')) {
      result += ' '
    } else if (part.startsWith('$') && part.length > 1) {
      const end = sql.indexOf(part, token.lastIndex)
      token.lastIndex = end < 0 ? sql.length : end + part.length
      result += mask ? "''" : sql.slice(start, token.lastIndex)
    } else if (mask && part.startsWith('"')) {
      result += 'quoted_identifier'
    } else {
      result += mask && part.includes("'") ? "''" : part
    }
  }
  return result
}

export function stripSqlComments(sql) {
  return scanSql(sql, false)
}

function statements(sql) {
  const parts = scanSql(sql, true)
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean)
  const result = []
  let atomicBody = false
  for (const part of parts) {
    if (atomicBody && /^end$/i.test(part)) {
      atomicBody = false
      continue
    }
    if (
      /^create\s+(?:or\s+replace\s+)?(?:function|procedure)\b[\s\S]*\bbegin\s+atomic\b/i.test(part)
    )
      atomicBody = true
    result.push(part)
  }
  return result
}

const TRANSACTION_CONTROL =
  /^(?:begin|start\s+transaction|commit|end|rollback|abort|savepoint|release|prepare\s+transaction)\b/i

function isConcurrent(statement) {
  return (
    /^(?:create\s+(?:unique\s+)?index|drop\s+index)\s+concurrently\b/i.test(statement) ||
    /^reindex\s*(?:\([^)]*\)\s*)?(?:index|table|schema|database|system)\s+concurrently\b/i.test(
      statement
    ) ||
    /^alter\s+table\b[\s\S]*\bdetach\s+partition\s+[^\s.]+(?:\s*\.\s*[^\s.]+)*\s+concurrently\b/i.test(
      statement
    )
  )
}

export function usesConcurrently(sql) {
  return statements(sql).some(isConcurrent)
}

export function inspectMigration(filename, sql) {
  const parts = statements(sql)
  const errors = []
  const warnings = []
  if (!parts.length) errors.push(filename + ': no executable SQL statements.')
  const control = parts
    .filter((s) => TRANSACTION_CONTROL.test(s))
    .map((s) => s.split(/\s+/)[0].toUpperCase())
  if (control.length)
    errors.push(
      filename + ': remove transaction control (' + [...new Set(control)].join(', ') + ').'
    )
  if (parts.some((s) => s.includes('\\')))
    errors.push(filename + ': psql commands are unsupported.')
  const concurrent = parts.some(isConcurrent)
  if (concurrent) {
    if (parts.length !== 1)
      errors.push(filename + ': isolate CONCURRENTLY in a single-statement migration.')
    warnings.push(
      filename +
        ': runs outside a transaction. Check for partial changes or invalid indexes before retrying if execution or ledger recording fails.'
    )
  }
  return { errors, warnings, concurrent }
}

export function scanDestructiveSql(sql) {
  const cleaned = stripSqlComments(sql)
  const hits = []
  for (const { label, regex } of DESTRUCTIVE_PATTERNS) {
    if (regex.test(cleaned)) {
      hits.push(label)
    }
  }
  return hits
}

export function validateMigrationDiff({
  changes,
  allMigrationFiles,
  readSql,
  dir = 'supabase/migrations',
}) {
  const errors = []
  const warnings = []
  const addedFiles = []
  const addedSet = new Set(changes.filter((c) => c.status === 'A').map((c) => basename(c.path)))

  const prefixCounts = new Map()
  let latestExistingTimestamp = ''
  for (const file of allMigrationFiles) {
    const match = file.match(/^(\d{14})_/)
    if (match) {
      const prefix = match[1]
      prefixCounts.set(prefix, [...(prefixCounts.get(prefix) ?? []), file])
      if (!addedSet.has(file) && prefix > latestExistingTimestamp) {
        latestExistingTimestamp = prefix
      }
    }
  }

  for (const change of changes) {
    const { status, path, newPath } = change
    if (status !== 'A') {
      const target = newPath ? `${path} -> ${newPath}` : path
      errors.push(
        `Existing migration changed (${status}): ${target}. Migrations are append-only once merged to main; add a new migration file instead.`
      )
      continue
    }

    const migrationPath = relative(dir, path)
    if (migrationPath !== basename(path)) {
      errors.push(`Nested migration path is not allowed: ${path}`)
      continue
    }

    const file = basename(path)
    addedFiles.push(file)

    if (!NEW_MIGRATION_PATTERN.test(file)) {
      errors.push(
        `Invalid migration filename "${file}". New migrations must match YYYYMMDDHHMMSS_snake_case.sql (use "npm run db:new <name>").`
      )
    } else {
      const prefix = file.slice(0, 14)
      const matches = prefixCounts.get(prefix) ?? []
      if (matches.length > 1) {
        errors.push(
          `Timestamp collision on prefix ${prefix}: ${matches.join(', ')}. Regenerate with "npm run db:new <name>".`
        )
      }
      if (latestExistingTimestamp && prefix < latestExistingTimestamp) {
        warnings.push(
          `${file}: timestamp (${prefix}) is older than the latest migration on main (${latestExistingTimestamp}). It will still apply on merge, but fresh-DB replay order will differ from production apply order.`
        )
      }
    }

    const sql = readSql(path)
    const inspection = inspectMigration(file, sql)
    errors.push(...inspection.errors)
    warnings.push(...inspection.warnings)

    const destructive = scanDestructiveSql(sql)
    if (destructive.length > 0) {
      warnings.push(
        `${file}: contains ${destructive.join(', ')}. Ensure the currently deployed Vercel build does not depend on removed/renamed objects during the deploy window (use expand-and-contract across two PRs if needed).`
      )
    }
  }

  return { errors, warnings, addedFiles }
}

function parseArgs(argv) {
  let base = 'origin/main'
  let dir = 'supabase/migrations'

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--base') {
      base = argv[++i]
      if (!base) throw new Error('--base requires a git ref')
    } else if (arg === '--dir') {
      dir = argv[++i]
      if (!dir) throw new Error('--dir requires a directory path')
    } else {
      throw new Error(`Unknown option: ${arg}`)
    }
  }

  return { base, dir }
}

export function writeSummary(lines) {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY
  if (!summaryPath) return
  appendFileSync(summaryPath, `${lines.join('\n')}\n`)
}

const git = (...args) => spawnSync('git', args, { encoding: 'utf8' })
export const annotate = (level, msg) =>
  process.env.GITHUB_ACTIONS === 'true' ? `::${level}::${msg}` : msg

// CI checkouts (Vercel CI, shallow Actions clones) may lack the base ref or enough
// history for `base...HEAD`. Fetch it once, then fail with a clear message.
function ensureMergeBase(base) {
  if (git('merge-base', base, 'HEAD').status === 0) return

  let fetchDetail = ''
  const [remote, ...branch] = base.split('/')
  if (branch.length > 0) {
    const shallow = git('rev-parse', '--is-shallow-repository').stdout.trim() === 'true'
    // Vercel CI clones without `origin`: its only remote is named by the repo URL.
    const remotes = git('remote').stdout.split('\n').filter(Boolean)
    const source = remotes.length === 1 && !remotes.includes(remote) ? remotes[0] : remote
    const fetchResult = git(
      'fetch',
      '--no-tags',
      ...(shallow ? ['--unshallow'] : []),
      source,
      `+refs/heads/${branch.join('/')}:refs/remotes/${base}`
    )
    if (git('merge-base', base, 'HEAD').status === 0) return
    fetchDetail = (fetchResult.stderr || fetchResult.error?.message || '').trim()
  }

  console.error(
    annotate(
      'error',
      `No merge base between ${base} and HEAD. Fetch the base branch with full history (git fetch --unshallow) or pass --base <ref>.`
    )
  )
  if (fetchDetail) {
    console.error(`git fetch details:\n${fetchDetail}`)
  }
  process.exit(1)
}

function main() {
  const { base, dir } = parseArgs(process.argv.slice(2))
  ensureMergeBase(base)

  const diffOutput = execFileSync(
    'git',
    ['diff', '--name-status', '--diff-filter=ACDMRTUXB', `${base}...HEAD`, '--', dir],
    { encoding: 'utf8' }
  )

  const changes = parseNameStatus(diffOutput)
  const allMigrationFiles = existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => f.endsWith('.sql'))
        .sort()
    : []

  const result = validateMigrationDiff({
    changes,
    dir,
    allMigrationFiles,
    readSql: (filePath) => readFileSync(join(process.cwd(), filePath), 'utf8'),
  })

  const summary = ['### Supabase Migration Check']
  if (changes.length === 0) {
    console.log('No migration changes detected.')
    summary.push('No migration changes detected.')
    writeSummary(summary)
    return
  }

  if (result.addedFiles.length > 0) {
    console.log(`Checked ${result.addedFiles.length} new migration(s):`)
    summary.push(`Checked **${result.addedFiles.length}** new migration(s):`)
    for (const file of result.addedFiles) {
      console.log(`  - ${file}`)
      summary.push(`- \`${file}\``)
    }
  }

  if (result.warnings.length > 0) {
    console.log('\nWarnings:')
    summary.push('\n#### Warnings (expand-and-contract check)')
    for (const warning of result.warnings) {
      console.warn(annotate('warning', warning))
      summary.push(`- ${warning}`)
    }
  }

  if (result.errors.length > 0) {
    console.error('\nErrors:')
    summary.push('\n#### Errors')
    for (const err of result.errors) {
      console.error(annotate('error', err))
      summary.push(`- ${err}`)
    }
    writeSummary(summary)
    process.exit(1)
  }

  console.log('\nAll migration checks passed.')
  summary.push('\nAll migration checks passed.')
  writeSummary(summary)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  main()
}
