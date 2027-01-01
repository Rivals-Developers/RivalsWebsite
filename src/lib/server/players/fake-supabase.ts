/**
 * Test-only in-memory stand-in for `supabaseAdmin`. App code never imports it.
 *
 * It implements the PostgREST calls the player services make (filters, order,
 * range, insert, update, delete, single/maybeSingle) and enforces the unique
 * and check constraints of the real schema, so a write the database would
 * refuse is refused here too. Tests seed it with `resetFakeDb`, read the stored
 * rows back with `rowsOf`, and force failures with `failWrites` / `failRpc`.
 */

export type Row = Record<string, unknown>
type Mode = 'select' | 'insert' | 'update' | 'delete'
type Predicate = (row: Row) => boolean
type Result = { data: unknown; error: { message: string } | null }

const ZERO_UUID = '00000000-0000-0000-0000-000000000000'
const lower = (v: unknown) => String(v).toLowerCase()
const isActive = (r: Row) => r.is_active === true && r.left_at == null

// Column defaults the real tables fill in when a row omits them.
const DEFAULTS: Record<string, Row> = {
  profiles: { display_name: null },
  riot_accounts: {
    profile_id: null,
    riot_tag: null,
    puuid: null,
    is_primary: false,
    label: null,
    verified_at: null,
    linked_at: null,
  },
  team_memberships: {
    profile_id: null,
    player_name: null,
    puuid: null,
    team_id: null,
    season_id: null,
    is_active: true,
    left_at: null,
  },
  player_match_map_stats: {
    profile_id: null,
    match_id: null,
    player_name: null,
    puuid: null,
    metadata: null,
  },
  rivals_group_stats: { profile_id: null, player_name: null },
}

// Each rule maps a row to a key; two rows with the same key break the index.
const UNIQUE: Record<string, Array<(r: Row) => string | null>> = {
  riot_accounts: [
    (r) => (r.puuid ? `puuid ${r.puuid}` : null),
    (r) => (r.profile_id ? `owned Riot ID ${lower(r.riot_name)}#${lower(r.riot_tag ?? '')}` : null),
    (r) => (r.is_primary && r.profile_id ? `one primary for ${r.profile_id}` : null),
  ],
  team_memberships: [
    (r) =>
      isActive(r) && r.profile_id
        ? `active spot for ${r.profile_id} in ${r.season_id ?? ZERO_UUID}`
        : null,
    (r) =>
      isActive(r) && r.player_name
        ? `active name ${lower(r.player_name)} in ${r.season_id ?? ZERO_UUID}`
        : null,
  ],
}

// Row checks. A primary account must belong to a profile.
const CHECKS: Record<string, Array<(r: Row) => boolean>> = {
  riot_accounts: [(r) => !r.is_primary || r.profile_id != null],
}

const tables = new Map<string, Row[]>()
const failingWrites = new Set<string>()
const failingRpcs = new Set<string>()
let seq = 0

function violation(table: string, rows: Row[]): string | null {
  for (const key of UNIQUE[table] ?? []) {
    const seen = new Set<string>()
    for (const row of rows) {
      const k = key(row)
      if (k === null) continue
      if (seen.has(k)) return `duplicate key violates unique constraint: ${k}`
      seen.add(k)
    }
  }
  for (const check of CHECKS[table] ?? []) {
    if (!rows.every(check)) return 'new row violates check constraint'
  }
  return null
}

/** Replace every table. Seed rows must already satisfy the schema's constraints. */
export function resetFakeDb(seed: Record<string, Row[]> = {}): void {
  tables.clear()
  failingWrites.clear()
  failingRpcs.clear()
  seq = 0
  for (const [table, rows] of Object.entries(seed)) {
    const full = rows.map((r) => ({ ...DEFAULTS[table], ...r }))
    const bad = violation(table, full)
    if (bad) throw new Error(`bad seed for ${table}: ${bad}`)
    tables.set(table, full)
  }
}

/** Copies of a table's rows, in insertion order. */
export function rowsOf(table: string): Row[] {
  return structuredClone(tables.get(table) ?? [])
}

/** Make every `mode` call on `table` return an error. */
export function failWrites(table: string, mode: Mode): void {
  failingWrites.add(`${table}.${mode}`)
}

export function failRpc(name: string): void {
  failingRpcs.add(name)
}

function escapeRegex(c: string): string {
  return c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** SQL LIKE pattern to a case-insensitive regex (`%` any run, `_` one char, `\` escapes). */
function likeRegex(pattern: string): RegExp {
  let re = ''
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]!
    if (ch === '\\' && i + 1 < pattern.length) re += escapeRegex(pattern[++i]!)
    else if (ch === '%') re += '.*'
    else if (ch === '_') re += '.'
    else re += escapeRegex(ch)
  }
  return new RegExp(`^${re}$`, 'is')
}

/** A PostgREST `or=(...)` expression: `col.eq|neq|ilike."value"`, `a->>k` json paths. */
function parseOr(expr: string): Predicate {
  const parts: string[] = []
  let current = ''
  let quoted = false
  for (const ch of expr) {
    if (ch === '"') quoted = !quoted
    if (ch === ',' && !quoted) {
      parts.push(current)
      current = ''
    } else current += ch
  }
  parts.push(current)

  const clauses = parts.map((part) => {
    const m = /^(.+?)\.(eq|neq|ilike|like)\.(.*)$/s.exec(part)
    if (!m) throw new Error(`fake-supabase: unsupported or() clause ${part}`)
    const [, col, op, raw] = m as unknown as [string, string, string, string]
    const value =
      raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1).replaceAll('""', '"') : raw
    const read = (r: Row): unknown => {
      if (!col.includes('->>')) return r[col]
      const [c, key] = col.split('->>') as [string, string]
      const obj = r[c]
      return obj && typeof obj === 'object' ? (obj as Row)[key] : null
    }
    return (r: Row): boolean => {
      const v = read(r)
      if (v == null) return false
      if (op === 'eq') return String(v) === value
      if (op === 'neq') return String(v) !== value
      if (op === 'like') {
        const rx = new RegExp(likeRegex(value).source)
        return rx.test(String(v))
      }
      return likeRegex(value).test(String(v))
    }
  })
  return (r) => clauses.some((c) => c(r))
}

/** Postgres ordering: nulls last ascending, booleans false before true. */
function compare(a: unknown, b: unknown): number {
  if (a === b) return 0
  if (a == null) return 1
  if (b == null) return -1
  if (typeof a === 'boolean' && typeof b === 'boolean') return Number(a) - Number(b)
  const x = String(a)
  const y = String(b)
  return x < y ? -1 : x > y ? 1 : 0
}

/** Apply a select list: `col`, `alias:col`, `alias:col->>key`, or `*`. */
function project(row: Row, cols: string | null): Row {
  if (!cols || cols.trim() === '*') return { ...row }
  const out: Row = {}
  for (const token of cols
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean)) {
    const [alias, col] = token.includes(':')
      ? (token.split(':').map((s) => s.trim()) as [string, string])
      : [token, token]
    if (col.includes('->>')) {
      const [c, key] = col.split('->>') as [string, string]
      const obj = row[c]
      out[alias] = obj && typeof obj === 'object' ? ((obj as Row)[key] ?? null) : null
    } else {
      out[alias] = row[col] ?? null
    }
  }
  return out
}

class Query implements PromiseLike<Result> {
  private predicates: Predicate[] = []
  private sorts: Array<{ col: string; asc: boolean }> = []
  private max: number | null = null
  private window: [number, number] | null = null
  private mode: Mode = 'select'
  private payload: Row | Row[] | null = null
  private cols: string | null = null
  private shape: 'maybe' | 'one' | null = null

  constructor(private readonly table: string) {}

  select(cols: string): this {
    this.cols = cols
    return this
  }
  insert(row: Row | Row[]): this {
    this.mode = 'insert'
    this.payload = row
    return this
  }
  /** Merges into the row with the same `onConflict` columns (default `id`), or adds one. */
  upsert(row: Row, opts?: { onConflict?: string }): this {
    const keys = (opts?.onConflict ?? 'id').split(',')
    const exists = (tables.get(this.table) ?? []).some((r) => keys.every((k) => r[k] === row[k]))
    if (!exists) return this.insert(row)
    for (const k of keys) this.eq(k, row[k])
    return this.update(row)
  }
  update(patch: Row): this {
    this.mode = 'update'
    this.payload = patch
    return this
  }
  delete(): this {
    this.mode = 'delete'
    return this
  }
  eq(col: string, value: unknown): this {
    this.predicates.push((r) => r[col] === value)
    return this
  }
  neq(col: string, value: unknown): this {
    this.predicates.push((r) => r[col] != null && r[col] !== value)
    return this
  }
  gt(col: string, value: unknown): this {
    this.predicates.push((r) => r[col] != null && compare(r[col], value) > 0)
    return this
  }
  in(col: string, values: unknown[]): this {
    this.predicates.push((r) => values.includes(r[col]))
    return this
  }
  is(col: string, _null: null): this {
    this.predicates.push((r) => r[col] == null)
    return this
  }
  not(col: string, op: 'is' | 'eq', value: unknown): this {
    if (op === 'is') this.predicates.push((r) => r[col] != null)
    else this.predicates.push((r) => r[col] !== value)
    return this
  }
  like(col: string, pattern: string): this {
    const re = new RegExp(likeRegex(pattern).source)
    this.predicates.push((r) => r[col] != null && re.test(String(r[col])))
    return this
  }
  ilike(col: string, pattern: string): this {
    const re = likeRegex(pattern)
    this.predicates.push((r) => r[col] != null && re.test(String(r[col])))
    return this
  }
  or(expr: string): this {
    this.predicates.push(parseOr(expr))
    return this
  }
  order(col: string, opts?: { ascending?: boolean }): this {
    this.sorts.push({ col, asc: opts?.ascending !== false })
    return this
  }
  limit(n: number): this {
    this.max = n
    return this
  }
  range(from: number, to: number): this {
    this.window = [from, to]
    return this
  }
  maybeSingle(): this {
    this.shape = 'maybe'
    return this
  }
  single(): this {
    this.shape = 'one'
    return this
  }

  private reply(rows: Row[]): Result {
    if (this.mode !== 'select' && this.cols === null) return { data: null, error: null }
    const projected = rows.map((r) => project(r, this.cols))
    if (this.shape === 'one' && projected.length !== 1) {
      return {
        data: null,
        error: { message: 'JSON object requested, multiple (or no) rows returned' },
      }
    }
    if (this.shape === 'maybe' && projected.length > 1) {
      return {
        data: null,
        error: { message: 'JSON object requested, multiple (or no) rows returned' },
      }
    }
    if (this.shape) return { data: projected[0] ?? null, error: null }
    return { data: projected, error: null }
  }

  private exec(): Result {
    const key = `${this.table}.${this.mode}`
    if (failingWrites.has(key)) return { data: null, error: { message: `forced ${key} failure` } }

    const current = tables.get(this.table) ?? []

    if (this.mode === 'insert') {
      const incoming = Array.isArray(this.payload) ? this.payload : [this.payload ?? {}]
      const inserted = incoming.map((item) => {
        const row: Row = { ...DEFAULTS[this.table], ...item }
        seq += 1
        row.id ??= `row-${seq}`
        row.created_at ??= new Date(Date.UTC(2030, 0, 1) + seq * 1000).toISOString()
        return row
      })
      const next = [...current, ...inserted]
      const bad = violation(this.table, next)
      if (bad) return { data: null, error: { message: bad } }
      tables.set(this.table, next)
      return this.reply(inserted)
    }

    const hits = current.filter((r) => this.predicates.every((p) => p(r)))
    const hit = new Set(hits)

    if (this.mode === 'update') {
      // Undefined fields are left out of the JSON body, so they never reach the row.
      const patch = JSON.parse(JSON.stringify(this.payload ?? {})) as Row
      const updated: Row[] = []
      const next = current.map((r) => {
        if (!hit.has(r)) return r
        const u = { ...r, ...patch }
        updated.push(u)
        return u
      })
      const bad = violation(this.table, next)
      if (bad) return { data: null, error: { message: bad } }
      tables.set(this.table, next)
      return this.reply(updated)
    }

    if (this.mode === 'delete') {
      tables.set(
        this.table,
        current.filter((r) => !hit.has(r))
      )
      return this.reply(hits)
    }

    let rows = [...hits]
    if (this.sorts.length) {
      rows.sort((a, b) => {
        for (const { col, asc } of this.sorts) {
          const c = compare(a[col], b[col])
          if (c !== 0) return asc ? c : -c
        }
        return 0
      })
    }
    if (this.window) rows = rows.slice(this.window[0], this.window[1] + 1)
    if (this.max !== null) rows = rows.slice(0, this.max)
    return this.reply(rows)
  }

  then<T1 = Result, T2 = never>(
    onfulfilled?: ((value: Result) => T1 | PromiseLike<T1>) | null,
    onrejected?: ((reason: unknown) => T2 | PromiseLike<T2>) | null
  ): Promise<T1 | T2> {
    return Promise.resolve(this.exec()).then(onfulfilled, onrejected)
  }
}

export const supabaseAdmin = {
  from(table: string): Query {
    return new Query(table)
  },
  async rpc(name: string, args: Row = {}): Promise<{ data: null; error: Result['error'] }> {
    if (name === 'replace_player_match_stats' && !failingRpcs.has(name)) {
      const kept = (tables.get('player_match_stats') ?? []).filter(
        (r) => r.match_id !== args.p_match_id
      )
      tables.set('player_match_stats', [...kept, ...(args.p_rows as Row[])])
    }
    return {
      data: null,
      error: failingRpcs.has(name) ? { message: `forced rpc failure ${name}` } : null,
    }
  },
}
