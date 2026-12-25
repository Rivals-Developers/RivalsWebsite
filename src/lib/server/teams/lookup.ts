import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { getTeamLogoUrl } from '#lib/server/teams/logo.ts'

export type TeamSummary = {
  id: string
  name: string
  tag: string | null
  logo_url: string | null
}

/** Keeps `.in()` lists well under PostgREST's URL length limit. */
const ID_CHUNK = 100

/**
 * Teams by id, each read once. A list of matches names the same few teams over
 * and over, so read their ids with the matches and look the teams up here
 * rather than embedding both teams in every row. Reusing the returned objects
 * also keeps the page small: SvelteKit sends a repeated object only once.
 */
export async function loadTeamsById(
  ids: Iterable<string | null | undefined>
): Promise<Map<string, TeamSummary>> {
  const unique = [...new Set(ids)].filter((id): id is string => Boolean(id))
  const chunks: string[][] = []
  for (let i = 0; i < unique.length; i += ID_CHUNK) chunks.push(unique.slice(i, i + ID_CHUNK))
  const pages = await Promise.all(
    chunks.map((chunk) =>
      supabaseAdmin.from('teams').select('id, name, tag, logo_path').in('id', chunk)
    )
  )
  const teams = new Map<string, TeamSummary>()
  for (const { data, error } of pages) {
    if (error) throw new Error(`Failed to load teams: ${error.message}`)
    for (const { id, name, tag, logo_path } of data) {
      teams.set(id, { id, name, tag: tag ?? null, logo_url: getTeamLogoUrl({ logo_path }) })
    }
  }
  return teams
}
