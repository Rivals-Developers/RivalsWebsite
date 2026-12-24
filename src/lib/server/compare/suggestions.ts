import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { loadSearchIndex } from '#lib/server/search/index.ts'
import { loadPickerBatches } from '#lib/server/stats/picker-batches.ts'
import type { CompareKind } from '#lib/compare.ts'

/** One-click starting points for an empty comparison. */
export type CompareSuggestions = {
  /** Ready-made pairs, such as each season's final. */
  matchups: { label: string; ids: string[]; names: string[] }[]
  /** Single picks to add, such as the strongest players all time. */
  picks: { id: string; name: string; imageUrl: string | null; note: string | null }[]
  /** What `picks` are, for their heading. */
  picksLabel: string | null
}

/** Enough maps that one good night can't top the list. */
const MIN_MAPS_FOR_TOP = 20
const TOP_PICKS = 8
const FINALS_SHOWN = 4

/** The last few seasons' grand finals, newest first, as team pairs. */
async function seasonFinals(teamIds: Set<string>) {
  const { data } = await supabaseAdmin
    .from('seasons')
    .select('name, kind, winner_team_id, runner_up_team_id, ends_on')
    .eq('kind', 'rivals')
    .not('winner_team_id', 'is', null)
    .not('runner_up_team_id', 'is', null)
    .order('ends_on', { ascending: false })
    .limit(FINALS_SHOWN)
  return (data ?? [])
    .map((s) => ({
      label: `${s.name} final`,
      ids: [s.winner_team_id as string, s.runner_up_team_id as string],
    }))
    .filter((m) => m.ids.every((id) => teamIds.has(id)))
}

export async function loadCompareSuggestions(
  kind: CompareKind,
  fetch: typeof globalThis.fetch
): Promise<CompareSuggestions> {
  const index = await loadSearchIndex()

  if (kind === 'teams') {
    const teamById = new Map(index.teams.map((t) => [t.id, t]))
    const finals = await seasonFinals(new Set(teamById.keys()))
    return {
      matchups: finals.map((m) => ({ ...m, names: m.ids.map((id) => teamById.get(id)!.name) })),
      picks: [],
      picksLabel: null,
    }
  }

  const playerById = new Map(index.players.map((p) => [p.id, p]))
  const picker = await loadPickerBatches()
  const batchId = picker.allTimeBatchId
  const body = (await fetch(
    `/api/stats?limit=500${batchId ? `&batchId=${encodeURIComponent(batchId)}` : ''}`
  )
    .then((res) => res.json())
    .catch(() => ({ rows: [] }))) as {
    rows?: { profile_id?: string | null; games?: number | null; acs?: number | null }[]
  }

  const top = (body.rows ?? [])
    .filter((r) => r.profile_id && playerById.has(r.profile_id))
    .filter((r) => (r.games ?? 0) >= MIN_MAPS_FOR_TOP && r.acs != null)
    .sort((a, b) => (b.acs ?? 0) - (a.acs ?? 0))
    .slice(0, TOP_PICKS)

  const picks = top.map((r) => {
    const p = playerById.get(r.profile_id!)!
    return {
      id: p.id,
      name: p.name,
      imageUrl: p.avatarUrl,
      note: `${Math.round(r.acs ?? 0)} ACS`,
    }
  })

  // The top two make a natural first comparison.
  const matchups =
    picks.length >= 2
      ? [
          {
            label: 'Top two by ACS',
            ids: [picks[0]!.id, picks[1]!.id],
            names: [picks[0]!.name, picks[1]!.name],
          },
        ]
      : []

  return {
    matchups,
    picks,
    picksLabel: `Highest ACS all time (${MIN_MAPS_FOR_TOP}+ maps)`,
  }
}
