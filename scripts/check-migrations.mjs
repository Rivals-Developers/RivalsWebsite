#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, readdirSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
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

export function stripSqlComments(sql) {
  // Preserve single-quoted string literals so '--' or '/*' inside strings do not eat SQL.
  return sql.replace(/'(?:''|[^'])*'|\/\*[\s\S]*?\*\/|--[^\n]*/g, (match) =>
    match.startsWith("'") ? match : ''
  )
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

export function validateMigrationDiff({ changes, allMigrationFiles, readSql }) {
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

    const relative = path.replace(/^supabase\/migrations\//, '')
    if (relative.includes('/')) {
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
    if (stripSqlComments(sql).trim().length === 0) {
      errors.push(`Migration file "${file}" has no executable SQL statements.`)
      continue
    }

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

function writeSummary(lines) {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY
  if (!summaryPath) return
  appendFileSync(summaryPath, `${lines.join('\n')}\n`)
}

function main() {
  const { base, dir } = parseArgs(process.argv.slice(2))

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
      console.warn(`::warning::${warning}`)
      summary.push(`- ${warning}`)
    }
  }

  if (result.errors.length > 0) {
    console.error('\nErrors:')
    summary.push('\n#### Errors')
    for (const err of result.errors) {
      console.error(`::error::${err}`)
      summary.push(`- ${err}`)
    }
    writeSummary(summary)
    process.exit(1)
  }

  console.log('\nAll migration checks passed.')
  summary.push('\nAll migration checks passed.')
  writeSummary(summary)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main()
}
