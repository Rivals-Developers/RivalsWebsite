// Seed local Supabase Storage: create the buckets and copy every team/season/accolade
// logo the local database references from the public `team-logos` bucket of the
// project in `.env`.
//
// Why: the local schema was loaded without the storage buckets or files, so logos
// 404. A `supabase db reset` wipes them again. Re-run this after one.
//
// Reads (never writes) the source project over its public URLs. Writes only to the
// local stack from `.env.development.local`, and refuses any non-localhost target.
//
// Usage: npm run storage:seed-local
import { readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'

const read = (file: string) => parseEnv(readFileSync(file, 'utf8'))
const source = read('.env').PUBLIC_SUPABASE_URL
const local = read('.env.development.local')
const target = local.SUPABASE_URL
const key = local.SUPABASE_SERVICE_ROLE_KEY

if (!source || !target || !key)
  throw new Error(
    'Need PUBLIC_SUPABASE_URL in .env and SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY in .env.development.local'
  )
if (!/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(target))
  throw new Error(`Refusing non-local target ${target}`)

const MIME = ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml']
// Mirrors the inserts in supabase/migrations/20260207_001_competition_core.sql.
const BUCKETS = [
  { id: 'profile-icons', public: true, file_size_limit: 5242880, allowed_mime_types: MIME },
  { id: 'team-logos', public: true, file_size_limit: 5242880, allowed_mime_types: MIME },
  {
    id: 'stats-imports',
    public: false,
    file_size_limit: 52428800,
    allowed_mime_types: ['text/csv', 'application/vnd.ms-excel'],
  },
]
const auth = { Authorization: `Bearer ${key}`, apikey: key }

for (const b of BUCKETS) {
  const res = await fetch(`${target}/storage/v1/bucket`, {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: b.id, ...b }),
  })
  // Storage answers 400 "already exists" for a bucket that is there.
  if (!res.ok && !(await res.text()).includes('already exists'))
    throw new Error(`bucket ${b.id}: HTTP ${res.status}`)
}

const paths = new Set<string>()
for (const table of ['teams', 'seasons', 'accolades']) {
  const res = await fetch(`${target}/rest/v1/${table}?select=logo_path&logo_path=not.is.null`, {
    headers: auth,
  })
  if (!res.ok) throw new Error(`${table}: HTTP ${res.status} ${await res.text()}`)
  for (const row of (await res.json()) as { logo_path: string }[]) paths.add(row.logo_path)
}

let copied = 0
for (const p of paths) {
  const url = `/storage/v1/object/${p.split('/').map(encodeURIComponent).join('/')}`
  const src = await fetch(`${source}${url.replace('/object/', '/object/public/team-logos/')}`)
  if (!src.ok) {
    console.warn(`skip ${p}: source HTTP ${src.status}`)
    continue
  }
  const res = await fetch(`${target}${url.replace('/object/', '/object/team-logos/')}`, {
    method: 'POST',
    headers: {
      ...auth,
      'Content-Type': src.headers.get('content-type') ?? 'application/octet-stream',
      'x-upsert': 'true',
    },
    body: Buffer.from(await src.arrayBuffer()),
  })
  if (!res.ok) throw new Error(`upload ${p}: HTTP ${res.status} ${await res.text()}`)
  copied++
}
console.log(`Buckets ready; copied ${copied}/${paths.size} logos.`)
