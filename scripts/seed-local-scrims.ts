// Seed local scrim requests from the Season 4 teams.
//
// The scrim board only lists requests from teams in the active season, and Season 4's
// teams don't exist locally. So this reads Season 4's team list (public data) from the
// project in `.env`, adds those teams to the local active season, and gives each one an
// open scrim request over the coming week, with a few offers between them.
//
// Seeded teams are marked metadata.seed = 'scrims'. Re-running deletes them first
// (their requests and offers cascade), so it is safe to repeat; it never touches
// other teams. Writes only to the local stack, and refuses any non-localhost target.
//
// Usage: npm run scrims:seed-local
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'

const read = (file: string) => parseEnv(readFileSync(file, 'utf8'))
const prod = read('.env')
const local = read('.env.development.local')
const [source, sourceKey] = [prod.PUBLIC_SUPABASE_URL, prod.PUBLIC_SUPABASE_ANON_KEY]
const [target, key] = [local.SUPABASE_URL, local.SUPABASE_SERVICE_ROLE_KEY]
if (!source || !sourceKey || !target || !key) throw new Error('Missing Supabase env values')
if (!/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(target))
  throw new Error(`Refusing non-local target ${target}`)

type Row = Record<string, unknown>
async function api<T = Row[]>(base: string, k: string, path: string, init: RequestInit = {}) {
  const res = await fetch(`${base}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: k,
      Authorization: `Bearer ${k}`,
      'Content-Type': 'application/json',
      Prefer: 'return=representation',
    },
  })
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status} ${await res.text()}`)
  return (await res.json()) as T
}
const prodGet = (path: string) => api(source!, sourceKey!, path)
const db = (path: string, init?: RequestInit) => api(target!, key!, path, init)
const insert = (table: string, rows: Row[]) =>
  db(table, { method: 'POST', body: JSON.stringify(rows) })

const [season4] = await prodGet('seasons?select=id&code=eq.rivals4')
const [active] = await db('seasons?select=id&is_active=eq.true')
if (!season4 || !active) throw new Error('Need Season 4 in the source and an active local season')

await db('teams?metadata->>seed=eq.scrims', { method: 'DELETE' })

// Teams with an approved name/tag already in the active season would break its unique index.
const existing = await db(`teams?select=name,tag&season_id=eq.${active.id}`)
const taken = new Set(
  existing.flatMap((t) => [`n:${String(t.name).toLowerCase()}`, `t:${String(t.tag).toLowerCase()}`])
)
const s4 = await prodGet(
  `teams?select=name,tag,org,logo_path&season_id=eq.${season4.id}&status=eq.active&order=name`
)
const fresh = s4.filter(
  (t) =>
    !taken.has(`n:${String(t.name).toLowerCase()}`) &&
    !taken.has(`t:${String(t.tag).toLowerCase()}`)
)
const teams = await insert(
  'teams',
  fresh.map((t) => ({
    ...t,
    status: 'active',
    approval_status: 'approved',
    approval_notes: 'Seeded for scrims',
    season_id: active.id,
    metadata: { seed: 'scrims' },
  }))
)

// All times are in the future: tomorrow 00:00 UTC (evening in Central Time) onward.
const base = new Date()
base.setUTCHours(24, 0, 0, 0)
const HOUR = 3_600_000
const POOL = ['Haven', 'Corrode', 'Breeze', 'Split', 'Abyss', 'Pearl', 'Bind']
const NOTES = [
  'Warming up for playoffs, any rank is fine.',
  'Want to practice defense on Abyss.',
  null,
  'Prefer a quick set, we have a hard stop.',
  null,
  'Open to anything, just want reps.',
]
const requests = await insert(
  'scrim_requests',
  teams.map((t, i) => {
    const start = new Date(+base + ((i % 6) * 24 + (i % 3)) * HOUR)
    const map_count = [1, 2, 3, 3, 5][i % 5]
    return {
      team_id: t.id,
      window_start: start.toISOString(),
      window_end: new Date(+start + map_count * HOUR).toISOString(),
      map_count,
      maps: i % 3 === 0 ? [] : POOL.slice(i % 4, (i % 4) + Math.min(map_count, 2)),
      note: NOTES[i % NOTES.length],
    }
  })
)

// Every third request gets an offer from the next team, for the full window.
const offers = requests.flatMap((r, i) =>
  i % 3 === 0 && teams.length > 1
    ? [
        {
          request_id: r.id,
          team_id: teams[(i + 1) % teams.length].id,
          proposed_at: r.window_start,
          block_count: r.map_count,
          note: 'We can do this time.',
        },
      ]
    : []
)
if (offers.length) await insert('scrim_offers', offers)

console.log(`Seeded ${teams.length} teams, ${requests.length} requests, ${offers.length} offers.`)
if (fresh.length < s4.length)
  console.log(
    `Skipped ${s4.length - fresh.length} Season 4 teams whose name or tag is already in the active season.`
  )
// Copy the new teams' logo files too; skipped quietly if it fails.
execFileSync('npm', ['run', '-s', 'storage:seed-local'], { stdio: 'inherit' })
