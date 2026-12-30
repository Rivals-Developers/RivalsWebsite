import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { getViewerProfileId } from '#lib/server/auth/viewer.ts'
import { getTeamLogoUrl } from '#lib/server/teams/logo.ts'
import { loadQueuedTeams } from '#lib/server/teams/queued.ts'
import { loadCurrentStandings } from '#lib/server/leaderboard/standings.ts'
import { loadCurrentWeeklyPerformers } from '#lib/server/leaderboard/weekly-performers.ts'
import { currentStage, stageSlots, type StageProgress } from '#lib/seasons/stage-brackets.ts'
import { cardVersion, STATIC_PAGE_META, type PageMeta } from '#lib/meta.ts'

export type { StandingsRow } from '#lib/server/leaderboard/standings.ts'

type TeamRel = {
  id: string
  name: string
  tag?: string | null
  logo_path?: string | null
  approval_status?: string | null
  metadata?: Record<string, unknown> | null
}

/** The signed-in viewer's team, if they are on one. Never cached. */
async function loadMyTeam(user: App.Locals['user']) {
  const profileId = await getViewerProfileId(user)
  if (!profileId) return null

  const { data: membership } = await supabaseAdmin
    .from('team_memberships')
    .select('team_id, role, teams (id, name, tag, logo_path, approval_status, metadata)')
    .eq('profile_id', profileId)
    .eq('is_active', true)
    .is('left_at', null)
    .maybeSingle()

  const rel = (membership as { teams?: TeamRel | TeamRel[] | null } | null)?.teams
  const team = Array.isArray(rel) ? rel[0] : rel
  if (team?.approval_status !== 'approved') return null
  if ((await loadQueuedTeams()).has(team.id)) return null

  return {
    id: team.id,
    name: team.name,
    tag: team.tag ?? null,
    logo_url: getTeamLogoUrl(team),
    role: (membership as { role?: string | null } | null)?.role ?? null,
  }
}

export const load = async ({
  locals,
  depends,
}: {
  locals: App.Locals
  depends?: (dep: string) => void
}) => {
  depends?.('app:viewer')
  // Only the shared standings are cached — myTeam is per-viewer and must not
  // be served from a shared cache.
  const standings = await loadCurrentStandings()
  // Between seasons, or an outage.
  if (standings.rows.length === 0) locals.skipEdgeCache = true

  // A past season's final table has no "your team": memberships carry across seasons.
  // Before a season's teams are in, an old membership would name last season's team.
  const live = !standings.archived && !standings.upcoming && standings.season?.id
  const [myTeam, weeklyPerformers] = await Promise.all([
    live ? loadMyTeam(locals.user) : null,
    // The running season's best players this week; none between seasons.
    live ? loadCurrentWeeklyPerformers(standings.season!.id) : null,
  ])

  // Decided here, not in the browser, so both render the same stage.
  const { bracket } = standings
  const progress: StageProgress[] = standings.stageBrackets.map((stage) => ({
    key: stage.key,
    slots: stageSlots(stage),
  }))
  if (bracket) {
    progress.push({
      key: 'playoffs',
      slots: bracket.slots.map((s) => ({
        winnerId: s.winnerId,
        at: bracket.series[s.id]?.at ?? null,
      })),
    })
  }

  // The generated standings card (/og/leaderboard.png). The `v` changes with
  // the table, so Discord fetches a fresh image.
  const meta: PageMeta = {
    ...STATIC_PAGE_META['/leaderboard']!,
    image: `/og/leaderboard.png?v=${cardVersion([
      standings.season?.name ?? null,
      standings.rows.slice(0, 8).map((r) => [r.id, r.name, r.logo_url, r.stats]),
    ])}`,
    largeImage: true,
  }

  return {
    meta,
    rows: standings.rows,
    groups: standings.groups,
    seeds: standings.seeds,
    batch: standings.batch,
    season: standings.season,
    zones: standings.zones,
    bracket,
    stageBrackets: standings.stageBrackets,
    currentStage: currentStage(progress, Date.now()),
    archived: standings.archived,
    upcoming: standings.upcoming,
    myTeam,
    weeklyPerformers,
    viewer: { isAdmin: locals.user?.role === 'admin' },
  }
}
