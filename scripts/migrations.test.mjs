import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  NEW_MIGRATION_PATTERN,
  parseNameStatus,
  scanDestructiveSql,
  stripSqlComments,
  validateMigrationDiff,
} from './check-migrations.mjs'
import {
  buildAtomicApplySql,
  buildBaselineSql,
  computePendingMigrations,
  dbUrlToPgEnv,
  loadLegacyNames,
  selectBaselineFiles,
  sha256Hex,
  usesConcurrently,
} from './apply-migrations.mjs'

describe('check-migrations', () => {
  it('parses git diff --name-status lines including renames', () => {
    const parsed = parseNameStatus(
      [
        'A\tsupabase/migrations/20261218153000_add_index.sql',
        'M\tsupabase/migrations/20261218_001_old.sql',
        'R100\tsupabase/migrations/a.sql\tsupabase/migrations/b.sql',
      ].join('\n')
    )

    assert.deepEqual(parsed, [
      { status: 'A', path: 'supabase/migrations/20261218153000_add_index.sql', newPath: null },
      { status: 'M', path: 'supabase/migrations/20261218_001_old.sql', newPath: null },
      { status: 'R100', path: 'supabase/migrations/a.sql', newPath: 'supabase/migrations/b.sql' },
    ])
  })

  it('passes for a valid new 14-digit migration with additive SQL', () => {
    const file = '20261218153000_add_scrim_notes.sql'
    const result = validateMigrationDiff({
      changes: [{ status: 'A', path: `supabase/migrations/${file}`, newPath: null }],
      allMigrationFiles: ['20261218_001_legacy.sql', file],
      readSql: () => 'alter table public.scrim_requests add column if not exists notes text;\n',
    })

    assert.deepEqual(result.errors, [])
    assert.deepEqual(result.warnings, [])
    assert.deepEqual(result.addedFiles, [file])
  })

  it('rejects modifying, deleting, or renaming existing migrations', () => {
    const result = validateMigrationDiff({
      changes: [
        { status: 'M', path: 'supabase/migrations/20261218_001_old.sql', newPath: null },
        { status: 'D', path: 'supabase/migrations/20261217_001_old.sql', newPath: null },
        {
          status: 'R100',
          path: 'supabase/migrations/20261216_001_old.sql',
          newPath: 'supabase/migrations/20261216_001_new.sql',
        },
      ],
      allMigrationFiles: [],
      readSql: () => '',
    })

    assert.equal(result.errors.length, 3)
    assert.match(result.errors[0], /append-only/i)
  })

  it('rejects non-14-digit filenames on newly added migrations', () => {
    const file = '20261218_002_hand_numbered.sql'
    const result = validateMigrationDiff({
      changes: [{ status: 'A', path: `supabase/migrations/${file}`, newPath: null }],
      allMigrationFiles: [file],
      readSql: () => 'select 1;',
    })

    assert.equal(result.errors.length, 1)
    assert.match(result.errors[0], /YYYYMMDDHHMMSS_snake_case\.sql/)
  })

  it('rejects duplicate 14-digit timestamp prefixes', () => {
    const a = '20261218153000_first.sql'
    const b = '20261218153000_second.sql'
    const result = validateMigrationDiff({
      changes: [{ status: 'A', path: `supabase/migrations/${b}`, newPath: null }],
      allMigrationFiles: [a, b],
      readSql: () => 'select 1;',
    })

    assert.equal(result.errors.length, 1)
    assert.match(result.errors[0], /Timestamp collision/)
  })

  it('warns when a new 14-digit migration sorts before an existing one on main', () => {
    const existing = '20261218160000_dev_b.sql'
    const older = '20261218150000_dev_a.sql'
    const result = validateMigrationDiff({
      changes: [{ status: 'A', path: `supabase/migrations/${older}`, newPath: null }],
      allMigrationFiles: [older, existing],
      readSql: () => 'select 1;',
    })

    assert.deepEqual(result.errors, [])
    assert.equal(result.warnings.length, 1)
    assert.match(result.warnings[0], /older than the latest migration on main/)
  })

  it('rejects empty or comment-only migration files', () => {
    const file = '20261218153001_empty.sql'
    const result = validateMigrationDiff({
      changes: [{ status: 'A', path: `supabase/migrations/${file}`, newPath: null }],
      allMigrationFiles: [file],
      readSql: () => '-- just a comment\n/* block comment */\n   \n',
    })

    assert.equal(result.errors.length, 1)
    assert.match(result.errors[0], /no executable SQL/i)
  })

  it('detects destructive SQL across object types and handles -- inside string literals', () => {
    assert.deepEqual(scanDestructiveSql('drop function public.f();'), ['DROP FUNCTION'])
    assert.deepEqual(scanDestructiveSql('drop materialized view public.v;'), ['DROP VIEW'])
    assert.deepEqual(scanDestructiveSql('drop policy p on public.t;'), ['DROP POLICY'])
    assert.deepEqual(scanDestructiveSql('alter table t drop constraint c;'), ['DROP CONSTRAINT'])
    assert.deepEqual(scanDestructiveSql('truncate table public.t;'), ['TRUNCATE'])
    assert.deepEqual(scanDestructiveSql("insert into t values ('a--b'); drop table t;"), [
      'DROP TABLE',
    ])
    assert.deepEqual(
      scanDestructiveSql('-- Do not DROP TABLE here\n/* RENAME COLUMN */\nselect 1;'),
      []
    )
    assert.equal(stripSqlComments("select 'a--b'; -- comment").trim(), "select 'a--b';")
  })
})

describe('apply-migrations', () => {
  it('queues out-of-order unapplied migrations and flags drifted checksums', () => {
    const oldApplied = {
      filename: '20261218150000_dev_b.sql',
      content: 'select 1;',
      sha256: sha256Hex('select 1;'),
    }
    const earlierUnapplied = {
      filename: '20261218140000_dev_a.sql',
      content: 'select 2;',
      sha256: sha256Hex('select 2;'),
    }
    const driftedFile = {
      filename: '20261217_001_edited.sql',
      content: 'select 3;',
      sha256: sha256Hex('select 3;'),
    }

    const appliedMap = new Map([
      [oldApplied.filename, oldApplied.sha256],
      [driftedFile.filename, sha256Hex('select 999;')],
    ])

    const { pending, skipped, drifted } = computePendingMigrations(
      [driftedFile, earlierUnapplied, oldApplied],
      appliedMap
    )

    assert.deepEqual(
      pending.map((f) => f.filename),
      [earlierUnapplied.filename]
    )
    assert.deepEqual(
      skipped.map((f) => f.filename),
      [driftedFile.filename, oldApplied.filename]
    )
    assert.equal(drifted.length, 1)
    assert.equal(drifted[0].filename, driftedFile.filename)
  })

  it('baselines only legacy migrations and never marks new 14-digit migrations as applied', () => {
    const legacy = {
      filename: '20261218_001_legacy.sql',
      content: 'select 1;',
      sha256: sha256Hex('select 1;'),
    }
    const fresh = {
      filename: '20261218153000_new_feature.sql',
      content: 'select 2;',
      sha256: sha256Hex('select 2;'),
    }

    const handNamed = {
      filename: '20261219_002_hand_named.sql',
      content: 'select 3;',
      sha256: sha256Hex('select 3;'),
    }
    const legacyNames = new Set([legacy.filename])

    assert.deepEqual(
      selectBaselineFiles([legacy, fresh, handNamed], legacyNames).map((f) => f.filename),
      [legacy.filename]
    )

    const baseline = buildBaselineSql([legacy, fresh, handNamed], legacyNames)
    assert.match(baseline, /20261218_001_legacy\.sql/)
    assert.doesNotMatch(baseline, /20261218153000_new_feature\.sql/)
    assert.doesNotMatch(baseline, /hand_named/)
  })

  it('ships a legacy snapshot that matches the 119 pre-automation files', () => {
    const names = loadLegacyNames()
    assert.equal(names.size, 119)
    assert.ok(![...names].some((n) => NEW_MIGRATION_PATTERN.test(n)))
  })

  it('parses SUPABASE_DB_URL into PG* env vars without exposing credentials in argv', () => {
    const env = dbUrlToPgEnv(
      'postgresql://postgres.ref:p%40ss%2Fword@aws-0-us-east-1.pooler.supabase.com:5432/postgres?sslmode=require'
    )
    assert.deepEqual(env, {
      PGHOST: 'aws-0-us-east-1.pooler.supabase.com',
      PGPORT: '5432',
      PGUSER: 'postgres.ref',
      PGPASSWORD: 'p@ss/word',
      PGDATABASE: 'postgres',
      PGSSLMODE: 'require',
    })
    assert.throws(() => dbUrlToPgEnv('https://example.com'), /postgres:\/\//)
  })

  it('detects CONCURRENTLY only outside SQL comments', () => {
    assert.equal(usesConcurrently('CREATE INDEX CONCURRENTLY idx_x ON t(a);'), true)
    assert.equal(
      usesConcurrently('-- CREATE INDEX CONCURRENTLY\nCREATE INDEX idx_x ON t(a);'),
      false
    )
  })

  it('builds atomic apply SQL wrapping migration and ledger insert', () => {
    const file = {
      filename: '20261218153000_add_x.sql',
      content: 'create table if not exists public.x (id int);',
      sha256: sha256Hex('create table if not exists public.x (id int);'),
    }

    const atomic = buildAtomicApplySql(file)
    assert.match(atomic, /^BEGIN;\nSET lock_timeout = '5s';\n/)
    assert.match(atomic, /create table if not exists public\.x/)
    assert.match(atomic, /INSERT INTO supabase_migrations\.applied_files/)
    assert.match(atomic, /COMMIT;\n$/)
  })
})
