import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { cachePublicPage } from '#lib/server/cache.ts'
import { getTeamLogoUrl } from '#lib/server/teams/logo.ts'
import { loadQueuedTeams } from '#lib/server/teams/queued.ts'
import { getSeasonLogoUrl } from '#lib/server/seasons/logo.ts'
import { normalizePickemSeeds } from '#lib/pickems.ts'
import { legacyBracketSeedCount } from '#lib/server/seasons/legacyBracket.ts'
import { resolveSeasonMvp } from '#lib/seasons/mvp.ts'

type TeamRel = { id: string; name: string; tag?: string | null; logo_path?: string | null }
type ProfileRel = { id: string; display_name: string | null }

function firstRel<T>(value: T | T[] | null | undefined): T | null {
  if (!value) return null
  return Array.isArray(value) ? (value[0] ?? null) : value
}

export const load = async ({ locals }: { locals: App.Locals }) => {
  return cachePublicPage(
    locals,
    'events',
    () => loadEvents(locals),
    // A failed read gives an empty list, which must not outlast the outage.
    (page) => page.seasons.length > 0
  )
}

async function loadEvents(locals: App.Locals) {
  const isAdmin = locals.user?.role === 'admin'

  const [{ data: seasons, error: seasonsError }, countsRes, queued] = await Promise.all([
    supabaseAdmin
      .from('seasons')
      .select(
        `
      id,
      code,
      name,
      starts_on,
      ends_on,
      is_active,
      kind,
      summary,
      metadata,
      logo_path,
      winner_team_id,
      runner_up_team_id,
      third_place_team_id,
      mvp_profile_id,
      created_at,
      winner:teams!seasons_winner_team_id_fkey (id, name, tag, logo_path),
      runner_up:teams!seasons_runner_up_team_id_fkey (id, name, tag, logo_path),
      third_place:teams!seasons_third_place_team_id_fkey (id, name, tag, logo_path),
      mvp:profiles!seasons_mvp_profile_id_fkey (id, display_name),
      pickem_events!pickem_events_season_id_fkey (
        format, config, pickem_matches (team_a_id, team_b_id)
      )
    `
      )
      .eq('pickem_events.format', 'bracket')
      .neq('pickem_events.status', 'draft')
      .order('is_active', { ascending: false })
      .order('starts_on', { ascending: false, nullsFirst: false })
      .order('created_at', { ascending: false }),
    supabaseAdmin.rpc('season_event_counts'),
    loadQueuedTeams(),
  ])

  if (seasonsError) {
    console.error('Failed to load seasons:', seasonsError)
    return { seasons: [], viewer: { isAdmin } }
  }

  type SeasonCountRow = {
    season_id: string
    match_count: number
    completed_count: number
    team_count: number
  }
  const countsBySeason = new Map<string, SeasonCountRow>()
  if (!countsRes.error && Array.isArray(countsRes.data)) {
    for (const row of countsRes.data as SeasonCountRow[]) {
      countsBySeason.set(row.season_id, row)
    }
  } else if (countsRes.error) {
    // Fallback if the RPC migration hasn't landed yet during a deploy window.
    const [{ data: matchRows }, { data: teamRows }] = await Promise.all([
      supabaseAdmin
        .from('matches')
        .select('season_id, status')
        .eq('approval_status', 'approved')
        .neq('status', 'cancelled'),
      supabaseAdmin.from('teams').select('season_id').eq('approval_status', 'approved'),
    ])
    for (const m of matchRows ?? []) {
      const sid = m.season_id as string | null
      if (!sid) continue
      const entry = countsBySeason.get(sid) ?? {
        season_id: sid,
        match_count: 0,
        completed_count: 0,
        team_count: 0,
      }
      entry.match_count++
      if (m.status === 'completed') entry.completed_count++
      countsBySeason.set(sid, entry)
    }
    for (const t of teamRows ?? []) {
      const sid = t.season_id as string | null
      if (!sid) continue
      const entry = countsBySeason.get(sid) ?? {
        season_id: sid,
        match_count: 0,
        completed_count: 0,
        team_count: 0,
      }
      entry.team_count++
      countsBySeason.set(sid, entry)
    }
  }

  for (const seasonId of queued.values()) {
    const entry = countsBySeason.get(seasonId)
    if (entry) entry.team_count--
  }

  const pickemBySeason = new Map<string, { format: string; seedCount: number; teamCount: number }>()
  for (const { id: seasonId, pickem_events } of seasons ?? [])
    for (const row of pickem_events) {
      const config =
        row.config && typeof row.config === 'object' ? (row.config as Record<string, unknown>) : {}
      const seedIds = normalizePickemSeeds(config.seeds).map((s) => s.teamId)
      // Only the top seeds are seeded; the teams they picked sit on the QF rows.
      const matchRows = (row.pickem_matches ?? []) as Array<{
        team_a_id: string | null
        team_b_id: string | null
      }>
      const teamCount = new Set(
        [...seedIds, ...matchRows.flatMap((m) => [m.team_a_id, m.team_b_id])].filter(Boolean)
      ).size
      pickemBySeason.set(seasonId, {
        format: row.format,
        seedCount: seedIds.length,
        teamCount,
      })
    }

  const today = new Date().toISOString().slice(0, 10)
  const normalized = (seasons ?? []).map((season) => {
    const winner = firstRel(season.winner as TeamRel | TeamRel[] | null)
    const runnerUp = firstRel(season.runner_up as TeamRel | TeamRel[] | null)
    const thirdPlace = firstRel(season.third_place as TeamRel | TeamRel[] | null)
    const mvp = firstRel(season.mvp as unknown as ProfileRel | ProfileRel[] | null)
    const pickem = pickemBySeason.get(season.id) ?? null
    const counts = countsBySeason.get(season.id)
    const matchCount = counts?.match_count ?? 0
    // Archived seasons keep their bracket in `seasons.metadata`, not the pick'em
    // tables — the detail page already falls back to it, so the list must too or
    // those seasons show no playoff label despite rendering a full bracket.
    const legacySeedCount =
      pickem && pickem.seedCount > 0 ? 0 : legacyBracketSeedCount(season.metadata)
    const playoffTeamCount = pickem?.seedCount ? pickem.teamCount : legacySeedCount
    // Not running yet: no champion, and either no dates, a future start, or no matches.
    const upcoming =
      !season.is_active &&
      !winner &&
      (!season.starts_on || season.starts_on > today || matchCount === 0)

    return {
      id: season.id,
      code: season.code,
      // Some names were saved with doubled spaces ("Season  2").
      name: String(season.name ?? '')
        .replace(/\s+/g, ' ')
        .trim(),
      starts_on: season.starts_on,
      ends_on: season.ends_on,
      is_active: season.is_active,
      upcoming,
      external: season.kind === 'external',
      summary: season.summary ?? null,
      logo_url: getSeasonLogoUrl(season),
      winner: winner
        ? {
            id: winner.id,
            name: winner.name,
            tag: winner.tag ?? null,
            logo_url: getTeamLogoUrl(winner),
          }
        : null,
      runner_up: runnerUp
        ? {
            id: runnerUp.id,
            name: runnerUp.name,
            tag: runnerUp.tag ?? null,
            logo_url: getTeamLogoUrl(runnerUp),
          }
        : null,
      third_place: thirdPlace
        ? {
            id: thirdPlace.id,
            name: thirdPlace.name,
            tag: thirdPlace.tag ?? null,
            logo_url: getTeamLogoUrl(thirdPlace),
          }
        : null,
      mvp: resolveSeasonMvp(mvp, season.metadata),
      match_count: matchCount,
      completed_count: counts?.completed_count ?? 0,
      team_count: counts?.team_count ?? 0,
      has_bracket: (pickem?.format === 'bracket' && pickem.seedCount > 0) || legacySeedCount > 0,
      // Teams in the bracket — how many made playoffs.
      playoff_team_count: playoffTeamCount,
    }
  })

  return { seasons: normalized, viewer: { isAdmin } }
}
