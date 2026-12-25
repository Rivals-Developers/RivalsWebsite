import { supabaseAdmin } from '#lib/supabase/admin.ts'
import type { MatchRel } from '#lib/server/players/profile-stats.ts'

/** Keeps `.in()` lists well under PostgREST's URL length limit. */
const ID_CHUNK = 100

type PlayedMap = {
  id: string
  map_name: string | null
  is_voided: boolean
  team_a_rounds: number | null
  team_b_rounds: number | null
}

type MapWithMatch = Omit<PlayedMap, 'id'> & {
  matches: { team_a_id: string | null; team_b_id: string | null; season_id: string | null }
}

/** A stat row with the match and the map it was recorded on. */
export type WithMatch<Row> = Row & { matches: MatchRel | null; match_maps: MapWithMatch | null }

/**
 * Add each stat row's match and map. A player has several rows per match, so
 * the matches are read once here instead of being embedded in every row.
 */
export async function attachMatches<
  Row extends { match_id: string | null; match_map_id: string | null },
>(rows: Row[]): Promise<Array<WithMatch<Row>>> {
  const ids = [...new Set(rows.map((r) => r.match_id))].filter((id): id is string => Boolean(id))
  const chunks: string[][] = []
  for (let i = 0; i < ids.length; i += ID_CHUNK) chunks.push(ids.slice(i, i + ID_CHUNK))
  const pages = await Promise.all(
    chunks.map((chunk) =>
      supabaseAdmin
        .from('matches')
        .select(
          `id, season_id, status, approval_status, scheduled_at, ended_at,
           team_a_id, team_b_id, team_a_score, team_b_score, winner_team_id,
           match_maps (id, map_name, is_voided, team_a_rounds, team_b_rounds)`
        )
        .in('id', chunk)
    )
  )

  const matches = new Map<string, MatchRel>()
  const maps = new Map<string, MapWithMatch>()
  for (const { data, error } of pages) {
    if (error) throw new Error(`Failed to load a player's matches: ${error.message}`)
    for (const { match_maps, ...match } of data) {
      matches.set(match.id, match)
      const { team_a_id, team_b_id, season_id } = match
      for (const { id, ...map } of match_maps as PlayedMap[])
        maps.set(id, { ...map, matches: { team_a_id, team_b_id, season_id } })
    }
  }
  return rows.map((row) => ({
    ...row,
    matches: matches.get(row.match_id ?? '') ?? null,
    match_maps: maps.get(row.match_map_id ?? '') ?? null,
  }))
}
