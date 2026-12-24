import { dev } from '$app/env'
import { error } from '@sveltejs/kit'
import type { PageServerLoad } from './$types'
import { getTeamLogoUrl } from '#lib/server/teams/logo.ts'
import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { getDemoVeto } from '#lib/server/matches/demo-veto.ts'
import { getValorantMapLookup, mapMinimapFor, mapThumbFor } from '#lib/server/valorant/maps.ts'

export const load: PageServerLoad = async ({ url }) => {
  if (!dev) error(404)
  // ?teams=Name A|Name B loads those teams (any season); ?teams=random picks two
  // approved teams from the active season instead of the first two by name.
  const named = url.searchParams.get('teams')?.split('|')
  const random = named?.length === 1 && named[0] === 'random'
  let query = supabaseAdmin
    .from('teams')
    .select('name, tag, logo_path, seasons!teams_season_id_fkey!inner(is_active)')
  if (!named || random) query = query.eq('seasons.is_active', true)
  else if (!random) query = query.in('name', named)
  query = query
    .eq('approval_status', 'approved')
    .not('logo_path', 'is', null)
    .order('name')
    .order('id')
  if (!random) query = query.limit(2)
  const [leagueTeams, lookup] = await Promise.all([query, getValorantMapLookup()])
  const rows = leagueTeams.data ?? []
  if (random) {
    for (let i = rows.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      ;[rows[i], rows[j]] = [rows[j], rows[i]]
    }
    rows.length = Math.min(rows.length, 2)
  }
  const initial = getDemoVeto()
  // Map art comes from valorant-api.com (cached), the same source as the match page.
  // Scenes reuse the ~65KB list art: the full splash is ~2.3MB per map.
  const mapImages = (pick: (map: string) => string | null) =>
    Object.fromEntries(
      initial.veto.pool.flatMap((map) => {
        const url = pick(map)
        return url ? [[map, url]] : []
      })
    ) as Record<string, string>
  return {
    initial,
    art: mapImages((map) => mapThumbFor(lookup, map)),
    scenes: mapImages((map) => mapThumbFor(lookup, map)),
    plans: mapImages((map) => mapMinimapFor(lookup, map)),
    leagueTeams: rows.map((team) => ({
      name: team.name,
      tag: team.tag,
      logo: getTeamLogoUrl(team),
    })),
  }
}
