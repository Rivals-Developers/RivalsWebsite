import { centralInputValue } from '#lib/central-time.ts'
import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { publicDataCache } from '#lib/server/cache.ts'

/*
 * Queued teams: approved on the site but never announced in #team-creation.
 *
 * A team is only part of the event once it is announced (its first row in
 * team_roster_announcements). Until the season starts every approved team may
 * show; from the start date on, public pages leave the queued ones out.
 * Admin pages always show them.
 */

/** Announcements began on this date. Teams of earlier seasons have none and are not queued. */
const ANNOUNCEMENTS_SINCE = '2026-11-25'

const CACHE_KEY = 'queued-teams'

/** Team id -> season id, for every queued team of a season that has started. */
export type QueuedTeams = ReadonlyMap<string, string>

export async function loadQueuedTeams(): Promise<QueuedTeams> {
  try {
    return (await publicDataCache.wrap(CACHE_KEY, fetchQueuedTeams)) as QueuedTeams
  } catch (err) {
    // Showing a queued team for a moment beats taking every page down.
    console.error('Failed to load queued teams:', err)
    return new Map()
  }
}

async function fetchQueuedTeams(): Promise<QueuedTeams> {
  const today = centralInputValue(new Date()).slice(0, 10)
  const { data, error } = await supabaseAdmin
    .from('teams')
    .select(
      'id, season_id, season:seasons!teams_season_id_fkey!inner (id), team_roster_announcements (id)'
    )
    .eq('approval_status', 'approved')
    .eq('season.kind', 'rivals')
    .gte('season.starts_on', ANNOUNCEMENTS_SINCE)
    .lte('season.starts_on', today)
    // Only teams without a single announcement.
    .is('team_roster_announcements', null)
  if (error) throw new Error(error.message)
  return new Map((data ?? []).map((t) => [t.id as string, t.season_id as string]))
}

/** Call after announcing a team, before recalculating anything that leaves queued teams out. */
export function forgetQueuedTeams() {
  publicDataCache.delete(CACHE_KEY)
}

type MatchTeams = {
  status: string | null
  team_a_id: string | null
  team_b_id: string | null
}

/** A match still to be played by a queued team. Played ones stay: they are the opponent's record too. */
export function isQueuedMatch(match: MatchTeams, queued: QueuedTeams): boolean {
  if (match.status === 'completed') return false
  return queued.has(match.team_a_id ?? '') || queued.has(match.team_b_id ?? '')
}
