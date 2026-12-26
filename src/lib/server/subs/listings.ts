// Players without a team who want to sign with one as its sub.
import { error } from '@sveltejs/kit'
import { isRestrictedRole } from '#lib/server/auth/profile.ts'
import { leagueTeamsOf } from '#lib/server/scrims/sides.ts'
import { loadPlayerFacts, type SeasonRules } from '#lib/server/subs/players.ts'
import {
  bySkill,
  SUB_REQUEST_KIND,
  subRequestSubject,
  type Availability,
  type AvailableSub,
  type Role,
} from '#lib/subs.ts'
import { supabaseAdmin } from '#lib/supabase/admin.ts'

type Row = {
  profile_id: string
  days: number[]
  roles: Role[]
  earliest_start: number | null
  latest_start: number | null
  available_until: string
}
const COLUMNS = 'profile_id, days, roles, earliest_start, latest_start, available_until'

const toAvailability = (row: Row): Availability => ({
  days: row.days,
  roles: row.roles,
  earliestStart: row.earliest_start,
  latestStart: row.latest_start,
  availableUntil: row.available_until,
})

/** The player's own entry, or null when they are not available (or it ran out). */
export async function loadAvailability(profileId: string, now: Date): Promise<Availability | null> {
  const { data, error: e } = await supabaseAdmin
    .from('sub_availability')
    .select(COLUMNS)
    .eq('profile_id', profileId)
    .gt('available_until', now.toISOString())
    .maybeSingle()
  if (e) throw error(500, 'Failed to load your availability.')
  return data ? toAvailability(data as Row) : null
}

/**
 * Everyone listed who hasn't signed to a team since, for captains and admins only: it carries
 * Discord names. Ratings are included once the active season's are released.
 */
export async function loadAvailableSubs(now: Date, rules: SeasonRules): Promise<AvailableSub[]> {
  const { data, error: e } = await supabaseAdmin
    .from('sub_availability')
    .select(COLUMNS)
    .gt('available_until', now.toISOString())
  if (e) throw error(500, 'Failed to load available subs.')
  const rows = (data ?? []) as Row[]
  if (!rows.length) return []

  const ids = rows.map((row) => row.profile_id)
  const [players, teamIds] = await Promise.all([
    loadPlayerFacts(ids, rules, { withStats: true }),
    leagueTeamsOf(ids),
  ])
  const subs = rows.flatMap((row): AvailableSub[] => {
    const player = players.get(row.profile_id)
    if (!player || teamIds.has(row.profile_id) || isRestrictedRole(player.login.role)) return []
    const { login, ...facts } = player
    return [
      {
        ...toAvailability(row),
        ...facts,
        profileId: row.profile_id,
        discord: login.discord_username,
        canMessage: !!login.discord_id,
      },
    ]
  })
  return subs.sort(bySkill)
}

/** Profile ids of the players the team has already had the bot DM. */
export async function loadAsked(teamId: string): Promise<string[]> {
  const { data, error: e } = await supabaseAdmin
    .from('discord_posts')
    .select('subject_id')
    .eq('kind', SUB_REQUEST_KIND)
    // A row without a message is a send still in progress, or one that failed.
    .not('message_id', 'is', null)
    .like('subject_id', subRequestSubject(teamId, '%'))
  if (e) throw error(500, 'Failed to load who you have asked.')
  return (data ?? []).map((row) => (row.subject_id as string).split(':')[1]!)
}
