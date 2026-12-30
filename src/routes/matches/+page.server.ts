import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { cachePublicPage } from '#lib/server/cache.ts'
import { fetchAllRowsResult } from '#lib/server/supabase/fetch-all.ts'
import { loadTeamsById } from '#lib/server/teams/lookup.ts'
import { isQueuedMatch, loadQueuedTeams } from '#lib/server/teams/queued.ts'
import { isUnreachableError } from '#lib/server/supabase/unreachable.ts'
import { getStandingsRanksForSeasons } from '#lib/server/leaderboard/ranks.ts'
import { loadMatchOdds } from '#lib/server/predictions.ts'
import { loadRecentComments } from '#lib/server/comments/recent.ts'

export const load = async ({ locals }: { locals: App.Locals }) => {
  const [feed, recentComments, odds] = await Promise.all([
    // The feed is every match on record, so visitors share one copy of it.
    // A failed read must not outlast the outage.
    cachePublicPage(locals, 'matches', loadFeed, (page) => !page.loadFailed),
    loadRecentComments(8),
    loadMatchOdds(),
  ])
  return { ...feed, recentComments, odds, viewer: { isAdmin: locals.user?.role === 'admin' } }
}

/** Every approved match, with only the fields the list shows: it goes to the browser whole. */
async function loadFeed() {
  const [{ data: allMatches, error: matchesError }, { data: externalSeasons }, queued] =
    await Promise.all([
      fetchAllRowsResult(() =>
        supabaseAdmin
          .from('matches')
          .select(
            `
      id,
      season_id,
      status,
      best_of,
      scheduled_at,
      ended_at,
      team_a_score,
      team_b_score,
      designation:metadata->>designation,
      team_a_id,
      team_b_id
    `
          )
          .eq('approval_status', 'approved')
          // A cancelled match never happened; it stays on record for admins only.
          .neq('status', 'cancelled')
          .order('scheduled_at', { ascending: true, nullsFirst: false })
          .order('id')
      ),
      // External events (Shitter League) are hidden on the client by default.
      supabaseAdmin.from('seasons').select('id').eq('kind', 'external'),
      loadQueuedTeams(),
    ])
  const matches = allMatches.filter((m) => !isQueuedMatch(m, queued))

  const externalSeasonIds = new Set((externalSeasons ?? []).map((season) => season.id))

  let failure: unknown = matchesError
  const [teams, seeds] = await Promise.all([
    loadTeamsById(matches.flatMap((m) => [m.team_a_id, m.team_b_id])).catch((err) => {
      failure ??= err
      return null
    }),
    // Ranks span every season represented in the feed, so a historical match
    // still shows the standings from its own season.
    getStandingsRanksForSeasons(matches.map((m) => m.season_id)),
  ])

  if (failure) console.error('Failed to load matches:', failure)

  return {
    // Without its teams a match has nothing to show.
    matches: (teams ? matches : []).map(({ season_id, team_a_id, team_b_id, ...match }) => ({
      ...match,
      external: externalSeasonIds.has(season_id),
      team_a: teams?.get(team_a_id) ?? null,
      team_b: teams?.get(team_b_id) ?? null,
    })),
    seeds,
    // An unreachable database must not render as "no matches yet" — that reads
    // as an empty league rather than an outage.
    loadFailed: Boolean(failure),
    unreachable: isUnreachableError(failure),
  }
}
