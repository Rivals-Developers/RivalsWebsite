import type { PageServerLoad } from './$types'
import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { getViewerProfileId } from '#lib/server/auth/viewer.ts'
import { cacheForNonAdmins } from '#lib/server/cache.ts'
import { safeInt } from '#lib/server/parse.ts'
import { loadIdentityDisplayNames } from '#lib/server/players/riot-identities.ts'
import { loadPickerBatches } from '#lib/server/stats/picker-batches.ts'

function normalizeSort(value: string | null): string {
  const v = String(value ?? '')
    .trim()
    .toLowerCase()
  const allowed = new Set([
    'player_name',
    'agents',
    'games',
    'games_won',
    'games_lost',
    'win_pct',
    'rounds',
    'rounds_won',
    'rounds_lost',
    'round_win_pct',
    'acs',
    'kd',
    'kast_pct',
    'adr',
    'kills',
    'deaths',
    'assists',
    'kpg',
    'kpr',
    'dpg',
    'dpr',
    'apg',
    'apr',
    'fk',
    'fd',
    'fkpg',
    'fdpg',
    'hs_pct',
    'plants',
    'plants_per_game',
    'defuses',
    'defuses_per_game',
    'league_rank',
    'mk_2k',
    'mk_3k',
    'mk_4k',
    'mk_5k',
    'mk_6k',
    'mk_7k',
    'clutches_won',
    'clutches_attempted',
    'slr',
  ])
  return allowed.has(v) ? v : 'acs'
}

function normalizeDir(value: string | null, sort: string): 'asc' | 'desc' {
  const v = String(value ?? '')
    .trim()
    .toLowerCase()
  if (v === 'asc' || v === 'desc') return v
  return sort === 'player_name' ? 'asc' : 'desc'
}

// Remembers the last stats table a visitor picked, so /stats with no batchId
// reopens it instead of falling back to the default batch.
const LAST_BATCH_COOKIE = 'stats_last_batch'
const LAST_BATCH_MAX_AGE = 60 * 60 * 24 * 365

/** One batch's rows, with the names the site shows for its players. */
async function loadStats(fetch: typeof globalThis.fetch, batchId: string | null) {
  const res = await fetch(
    `/api/stats?limit=500${batchId ? `&batchId=${encodeURIComponent(batchId)}` : ''}`
  )
  const body = await res.json().catch(() => ({}))

  // Stat rows carry the Riot name from the import; claimed players are shown
  // under their chosen profile name instead, like everywhere else on the site.
  const rows = body.rows ?? []
  const profileIds = Array.from(
    new Set(
      (rows as Record<string, unknown>[])
        .map((r) => r.profile_id)
        .filter((id): id is string => typeof id === 'string')
    )
  )
  if (profileIds.length > 0) {
    const { data: profiles } = await supabaseAdmin
      .from('profiles')
      .select('id, display_name')
      .in('id', profileIds)
    const nameById = new Map((profiles ?? []).map((p) => [p.id as string, p.display_name || null]))
    for (const r of rows as Record<string, unknown>[]) {
      r.profile_name =
        typeof r.profile_id === 'string' ? (nameById.get(r.profile_id) ?? null) : null
    }
  }

  // Unclaimed rows: players who never logged in may still have a name an admin
  // set on their match identity.
  if ((rows as Record<string, unknown>[]).some((r) => !r.profile_id)) {
    const identityNames = await loadIdentityDisplayNames().catch((err) => {
      console.warn('Failed to load identity display names for stats:', err)
      return new Map<string, string>()
    })
    if (identityNames.size > 0) {
      for (const r of rows as Record<string, unknown>[]) {
        if (r.profile_id) continue
        const key = String(r.player_name ?? '')
          .trim()
          .toLowerCase()
        r.profile_name = identityNames.get(key) ?? identityNames.get(key.split('#')[0]) ?? null
      }
    }
  }

  // The table never shows these, and there can be 500 rows.
  for (const r of rows as Record<string, unknown>[]) {
    delete r.econ_rating
    delete r.import_batch_id
    delete r.imported_at
  }

  return { ...body, rows }
}

/** Who the signed-in visitor is in the table, for the Find me button. */
async function loadViewer(user: App.Locals['user']) {
  const profileId = await getViewerProfileId(user)
  if (!profileId) return null

  // Stat rows imported before the player linked their account carry only
  // the Riot name, so Find me matches those as well as the profile id.
  const { data: directory } = await supabaseAdmin
    .from('player_directory')
    .select('riot_ids')
    .eq('profile_id', profileId)
    .maybeSingle()
  const riotNames = new Set<string>()
  for (const id of (directory?.riot_ids as string[] | null) ?? []) {
    const full = String(id).trim().toLowerCase()
    if (!full) continue
    riotNames.add(full)
    riotNames.add(full.split('#')[0])
  }
  return { profileId, riotNames: [...riotNames] }
}

export const load: PageServerLoad = async ({ fetch, url, locals, cookies }) => {
  const urlBatchId = url.searchParams.get('batchId')
  const rememberedBatchId = urlBatchId ? null : (cookies.get(LAST_BATCH_COOKIE) ?? null)
  const initialQ = String(url.searchParams.get('q') ?? '')
  // Null when the link names no minimum: the page then applies its own default.
  const minGamesParam = url.searchParams.get('minGames')
  const initialMinGames = minGamesParam === null ? null : Math.max(0, safeInt(minGamesParam, 0))
  const initialSort = normalizeSort(url.searchParams.get('sort'))
  const initialDir = normalizeDir(url.searchParams.get('dir'), initialSort)
  // Toggles ride in the URL because changing batch is a full navigation,
  // which would otherwise reset them.
  const initialRankSort = url.searchParams.get('rankSort') === '1'
  const initialDisregardTier = url.searchParams.get('ignoreTier') === '1'
  // `view=graphs` is the old link for the chart, from before it moved under the table.
  const initialChart =
    url.searchParams.get('chart') === '1' || url.searchParams.get('view') === 'graphs'

  const fetchStats = (batchId: string | null) =>
    cacheForNonAdmins(
      locals.user,
      `stats:${batchId ?? ''}`,
      () => loadStats(fetch, batchId),
      // No batch means an unknown id or a failed read.
      (stats) => Boolean(stats.batch)
    )

  const [firstBody, viewer, { batches: pickerBatches, events }] = await Promise.all([
    fetchStats(urlBatchId ?? rememberedBatchId),
    loadViewer(locals.user),
    cacheForNonAdmins(locals.user, 'stats:picker', loadPickerBatches),
  ])
  let body = firstBody
  // A remembered or linked batch may since have been deleted (or be a hidden
  // week batch); the API answers those with no batch, so fall back to the default.
  if ((urlBatchId || rememberedBatchId) && !body.batch) {
    if (rememberedBatchId) cookies.delete(LAST_BATCH_COOKIE, { path: '/stats' })
    body = await fetchStats(null)
  }
  if (urlBatchId && body.batch) {
    cookies.set(LAST_BATCH_COOKIE, urlBatchId, {
      path: '/stats',
      httpOnly: true,
      sameSite: 'lax',
      secure: url.protocol === 'https:',
      maxAge: LAST_BATCH_MAX_AGE,
    })
  }

  return {
    batchId: body.batchId ?? null,
    batch: body.batch ?? null,
    isExternal: body.seasonKind === 'external',
    rows: body.rows,
    batches: pickerBatches,
    events,
    viewer,
    initialQ,
    initialMinGames,
    initialSort,
    initialDir,
    initialRankSort,
    initialDisregardTier,
    initialChart,
  }
}
