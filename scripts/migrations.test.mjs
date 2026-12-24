import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  NEW_MIGRATION_PATTERN,
  parseNameStatus,
  scanDestructiveSql,
  stripSqlComments,
  usesConcurrently,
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
} from './apply-migrations.mjs'

// These tests put a fake `psql` shell script on PATH, which Windows cannot run. CI runs them on Linux.
const needsShell = { skip: process.platform === 'win32' && 'needs a POSIX shell' }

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
    // A quote inside a $$ body must not pair with a later string and swallow the comments.
    assert.deepEqual(scanDestructiveSql("select $$don't$$;\n-- DROP TABLE users\nselect 'x';"), [])
  })

  it('rejects transaction control in new migrations but not inside function bodies', () => {
    const check = (sql) =>
      validateMigrationDiff({
        changes: [
          { status: 'A', path: 'supabase/migrations/20261218153002_tx.sql', newPath: null },
        ],
        allMigrationFiles: ['20261218153002_tx.sql'],
        readSql: () => sql,
      }).errors

    for (const sql of [
      'begin;\ncreate table t (id int);\ncommit;',
      'create table t (id int); COMMIT;',
      'START TRANSACTION;\ncreate table t (id int);',
      'create table t (id int);\nrollback;',
      'create table t (id int);\nEND WORK;',
      'create table t (id int);\nabort;',
    ]) {
      const errors = check(sql)
      assert.equal(errors.length, 1, sql)
      assert.match(errors[0], /transaction control/)
    }

    for (const sql of [
      'create function f() returns void language plpgsql as $$\nbegin\n  perform 1;\nend;\n$$;',
      'CREATE FUNCTION f() RETURNS int LANGUAGE SQL BEGIN ATOMIC SELECT 1; END;',
      'create procedure p() language plpgsql as $body$ begin commit; end $body$;',
      "-- commit;\ninsert into notes values ('commit; rollback;');",
    ]) {
      assert.deepEqual(check(sql), [], sql)
    }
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

  it('detects only CONCURRENTLY statements that cannot run in a transaction', () => {
    for (const sql of [
      'CREATE INDEX CONCURRENTLY idx_x ON t(a);',
      'create unique index concurrently if not exists idx_x on t(a);',
      'DROP INDEX CONCURRENTLY idx_x;',
      'REINDEX (VERBOSE) INDEX CONCURRENTLY idx_x;',
      'ALTER TABLE t DETACH PARTITION t_2025 CONCURRENTLY;',
    ]) {
      assert.equal(usesConcurrently(sql), true, sql)
    }
    for (const sql of [
      '-- CREATE INDEX CONCURRENTLY\nCREATE INDEX idx_x ON t(a);',
      "create function f() returns void language plpgsql as $$ begin raise exception 'cannot update concurrently'; end $$;",
      "comment on table t is 'index concurrently';",
      'REFRESH MATERIALIZED VIEW CONCURRENTLY public.mv;',
    ]) {
      assert.equal(usesConcurrently(sql), false, sql)
    }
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
    assert.doesNotMatch(atomic, /ON CONFLICT/)
    assert.match(atomic, /COMMIT;\n$/)
  })
})

it('checks custom directories, nested comments and quoted identifiers', () => {
  const file = '20261218153002_tx.sql'
  const check = (sql) =>
    validateMigrationDiff({
      dir: 'db/sql',
      changes: [{ status: 'A', path: 'db/sql/' + file }],
      allMigrationFiles: [file],
      readSql: () => sql,
    })
  assert.deepEqual(check('SELECT 1 AS "commit; rollback;";').errors, [])
  assert.deepEqual(check("SELECT E'a\\\\b', 'c\\d';").errors, [])
  assert.match(check('\\i other.sql\nSELECT 1;').errors[0], /psql commands/)
  for (const sql of [
    'SELECT 1 AS "--"; COMMIT;',
    '/* outer /* inner */ note */ ROLLBACK;',
    "SELECT E'it\\'s'; COMMIT;",
  ])
    assert.match(check(sql).errors[0], /transaction control/)
  assert.equal(usesConcurrently('COMMENT ON COLUMN t."index concurrently" IS \'ok\';'), false)
  const detach = 'ALTER TABLE t DETACH PARTITION "old data" CONCURRENTLY;'
  assert.equal(usesConcurrently(detach), true)
  assert.match(check(detach).warnings[0], /outside a transaction/)
  assert.match(check(detach + ' SELECT 1;').errors[0], /single-statement/)
})

it('redacts invalid URLs and honors explicit connection settings', () => {
  assert.throws(
    () => dbUrlToPgEnv('postgres://user:100%pass@localhost/db'),
    /Invalid SUPABASE_DB_URL/
  )
  assert.throws(
    () => dbUrlToPgEnv('postgres://user:fake#password@localhost/db'),
    (e) => !JSON.stringify(e).includes('fake') && /Invalid SUPABASE_DB_URL/.test(e.message)
  )
  assert.equal(dbUrlToPgEnv('postgres://localhost/db').PGSSLMODE, 'require')
  assert.deepEqual(dbUrlToPgEnv('postgres://[::1]/db?sslmode=verify-full&sslrootcert=root.crt'), {
    PGHOST: '::1',
    PGDATABASE: 'db',
    PGSSLMODE: 'verify-full',
    PGSSLROOTCERT: 'root.crt',
  })
})

it('preflights all pending files and signals only completed applies', needsShell, (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'migration-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const output = join(dir, 'output')
  const log = join(dir, 'log')
  writeFileSync(
    join(dir, 'psql'),
    '#!/bin/sh\ncase "$*" in\n *to_regclass*) echo t;;\n *SELECT*) exit 0;;\n *) cat >> "$LOG"; exit "$STATUS";;\nesac\n',
    { mode: 0o700 }
  )
  const run = (mode = 'apply', status = 0) =>
    spawnSync(process.execPath, ['scripts/apply-migrations.mjs', '--mode', mode, '--dir', dir], {
      encoding: 'utf8',
      env: {
        PATH: dir + ':/usr/bin:/bin',
        LOG: log,
        STATUS: String(status),
        SUPABASE_DB_URL: 'postgres://localhost/db',
        GITHUB_OUTPUT: output,
      },
    })
  assert.equal(run().status, 0)
  assert.equal(existsSync(output), false)
  writeFileSync(join(dir, '20261218153001_a.sql'), 'SELECT 1;')
  const second = join(dir, '20261218153002_b.sql')
  writeFileSync(second, 'ROLLBACK;')
  assert.match(run().stderr, /transaction control/)
  assert.equal(existsSync(log), false)
  writeFileSync(second, 'CREATE INDEX CONCURRENTLY idx ON t(a);')
  assert.match(run('dry-run').stderr, /outside a transaction/)
  assert.equal(existsSync(log), false)
  assert.equal(run('apply', 1).status, 1)
  assert.equal(existsSync(output), false)
  rmSync(log)
  const result = run()
  assert.equal(result.status, 0, result.stderr)
  // a.sql runs in a transaction; the CONCURRENTLY file must run bare, then be recorded.
  const applied = readFileSync(log, 'utf8')
  assert.equal(applied.match(/BEGIN;/g)?.length, 1)
  assert.match(
    applied,
    /COMMIT;\nSET lock_timeout = '5s';\nCREATE INDEX CONCURRENTLY idx ON t\(a\);INSERT INTO/
  )
  assert.equal(readFileSync(output, 'utf8'), 'applied=true\n')
})

it('changes a remote database only from GitHub Actions', needsShell, (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'migration-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const log = join(dir, 'log')
  writeFileSync(join(dir, 'psql'), '#!/bin/sh\ntouch "$LOG"\necho t\n', { mode: 0o700 })
  const run = (mode, env = {}) =>
    spawnSync(process.execPath, ['scripts/apply-migrations.mjs', '--mode', mode, '--dir', dir], {
      encoding: 'utf8',
      env: {
        PATH: dir + ':/usr/bin:/bin',
        LOG: log,
        SUPABASE_DB_URL: 'postgres://db.example.com/db',
        ...env,
      },
    })
  for (const mode of ['apply', 'baseline'])
    assert.match(run(mode).stderr, /Refusing to .* remote database/)
  // No host in the URL would let psql fall back to PGHOST.
  assert.match(run('apply', { SUPABASE_DB_URL: 'postgres:///db' }).stderr, /Refusing/)
  assert.equal(existsSync(log), false)
  assert.doesNotMatch(run('apply', { GITHUB_ACTIONS: 'true' }).stderr, /Refusing/)
  assert.equal(existsSync(log), true)
})

it('refuses to apply before the ledger exists', needsShell, (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'migration-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(join(dir, '20261218153001_a.sql'), 'SELECT 1;')
  // Ledger lookup says "f"; any other psql call would write the log.
  writeFileSync(
    join(dir, 'psql'),
    '#!/bin/sh\ncase "$*" in\n *to_regclass*) echo f;;\n *) touch "$LOG";;\nesac\n',
    {
      mode: 0o700,
    }
  )
  const result = spawnSync(process.execPath, ['scripts/apply-migrations.mjs', '--dir', dir], {
    encoding: 'utf8',
    env: {
      PATH: dir + ':/usr/bin:/bin',
      LOG: join(dir, 'log'),
      SUPABASE_DB_URL: 'postgres://localhost/db',
    },
  })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /Run the one-time baseline first/)
  assert.equal(existsSync(join(dir, 'log')), false)
})

it('checks the migrations added since the base ref and fails clearly when it is missing', (t) => {
  const repo = mkdtempSync(join(tmpdir(), 'migration-git-'))
  t.after(() => rmSync(repo, { recursive: true, force: true }))
  const git = (...args) =>
    spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: repo })
  git('init', '-q', '-b', 'main')
  git('commit', '-q', '--allow-empty', '-m', 'base')
  git('checkout', '-q', '-b', 'feature')
  mkdirSync(join(repo, 'supabase/migrations'), { recursive: true })
  writeFileSync(join(repo, 'supabase/migrations/20261218153000_valid.sql'), 'select 1;\n')
  git('add', '.')
  git('commit', '-q', '-m', 'add migration')

  const result = spawnSync(
    process.execPath,
    [join(process.cwd(), 'scripts/check-migrations.mjs'), '--base', 'main'],
    { cwd: repo, encoding: 'utf8' }
  )
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /Checked 1 new migration\(s\):[\s\S]*20261218153000_valid\.sql/)

  const missing = spawnSync(
    process.execPath,
    [join(process.cwd(), 'scripts/check-migrations.mjs'), '--base', 'origin/missing'],
    { cwd: repo, encoding: 'utf8' }
  )
  assert.equal(missing.status, 1)
  assert.match(missing.stderr, /Could not diff origin\/missing\.\.\.HEAD\./)
  assert.match(missing.stderr, /Fetch the base branch with full history/)
  assert.doesNotMatch(missing.stderr, /at file:|node:child_process/)
})
