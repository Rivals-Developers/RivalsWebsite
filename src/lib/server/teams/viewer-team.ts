import { TtlCache } from '#lib/server/cache.ts'
import { leagueTeamsOf } from '#lib/server/scrims/sides.ts'
import { loadTeamsById, type TeamSummary } from '#lib/server/teams/lookup.ts'

// Every page view asks for it and rosters rarely change.
const viewerTeamCache = new TtlCache<TeamSummary | null>({ ttlMs: 60_000, maxEntries: 2000 })

/**
 * The current-season team the header links to, or null for a player on none.
 * Never throws: a failed read only leaves the link out, and is not cached.
 */
export async function getViewerTeam(profileId: string): Promise<TeamSummary | null> {
  try {
    return await viewerTeamCache.wrap(profileId, async () => {
      const teamId = (await leagueTeamsOf([profileId])).get(profileId)
      return teamId ? ((await loadTeamsById([teamId])).get(teamId) ?? null) : null
    })
  } catch (err) {
    console.error('Failed to load the team for the header', err)
    return null
  }
}
