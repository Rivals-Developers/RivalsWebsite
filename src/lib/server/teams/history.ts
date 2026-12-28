import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { getTeamLogoUrl } from '#lib/server/teams/logo.ts'
import { loadQueuedTeams } from '#lib/server/teams/queued.ts'

/**
 * A team's identity over time: edits to its own row (recorded by the
 * `teams_record_identity_change` trigger) and the rows it played under in other
 * seasons (`teams.continues_team_id`).
 */

export type TeamLink = { id: string; continues_team_id: string | null }

export type IdentityChangeRow = {
  id: number
  team_id: string
  field: 'name' | 'tag' | 'logo'
  old_value: string | null
  new_value: string | null
  hidden: boolean
  changed_at: string
}

type SeasonRel = { name?: string | null }

export type LineageTeamRow = {
  id: string
  name: string
  tag: string | null
  logo_path: string | null
  approval_status: string
  season?: SeasonRel | SeasonRel[] | null
}

const seasonName = (team: LineageTeamRow | undefined) =>
  [team?.season].flat()[0]?.name?.trim() || null

/** Every row of the same team, oldest season first. Just `[teamId]` when nothing is linked. */
export function lineageOf(teamId: string, links: TeamLink[]): string[] {
  const previous = new Map(links.map((l) => [l.id, l.continues_team_id]))
  const next = new Map(links.map((l) => [l.continues_team_id, l.id]))
  const line = [teamId]
  const seen = new Set(line)
  for (let id = previous.get(teamId); id && !seen.has(id); id = previous.get(id)) {
    seen.add(id)
    line.unshift(id)
  }
  for (let id = next.get(teamId); id && !seen.has(id); id = next.get(id)) {
    seen.add(id)
    line.push(id)
  }
  return line
}

/**
 * What the team page shows. Changes and former names stop at `teamId`'s own
 * season, so an old season's page doesn't call a later name a former one.
 */
export function buildTeamHistory(
  teamId: string,
  lineage: string[],
  teams: LineageTeamRow[],
  changes: IdentityChangeRow[],
  isAdmin: boolean
) {
  const byId = new Map(teams.map((t) => [t.id, t]))
  const visible = lineage.filter(
    (id) =>
      id === teamId || (byId.has(id) && (isAdmin || byId.get(id)!.approval_status === 'approved'))
  )
  const upToNow = visible.slice(0, visible.indexOf(teamId) + 1)

  const shown = changes
    .filter((c) => upToNow.includes(c.team_id) && (isAdmin || !c.hidden))
    .toSorted((a, b) => Date.parse(b.changed_at) - Date.parse(a.changed_at) || b.id - a.id)

  // Newest first: within a season, its old names come after the name it ended on.
  const current = byId.get(teamId)?.name.trim().toLowerCase()
  const formerNames = new Map<string, string>()
  for (const id of upToNow.toReversed()) {
    const names = [
      byId.get(id)?.name,
      ...shown
        .filter((c) => c.team_id === id && c.field === 'name' && !c.hidden)
        .map((c) => c.old_value),
    ]
    for (const name of names) {
      const key = name?.trim().toLowerCase()
      if (name && key && key !== current && !formerNames.has(key)) formerNames.set(key, name.trim())
    }
  }

  const logo = (path: string | null) => getTeamLogoUrl({ logo_path: path })
  return {
    formerNames: [...formerNames.values()],
    changes: shown.map((c) => ({
      id: c.id,
      field: c.field,
      from: c.field === 'logo' ? logo(c.old_value) : c.old_value,
      to: c.field === 'logo' ? logo(c.new_value) : c.new_value,
      hidden: c.hidden,
      changed_at: c.changed_at,
      season: c.team_id === teamId ? null : seasonName(byId.get(c.team_id)),
    })),
    /** Newest season first, this one included. Empty when no other season is linked. */
    seasons:
      visible.length > 1
        ? visible.toReversed().map((id) => {
            const team = byId.get(id)!
            return {
              id,
              name: team.name,
              tag: team.tag,
              logo_url: getTeamLogoUrl(team),
              season: seasonName(team),
            }
          })
        : [],
  }
}

export type TeamHistory = ReturnType<typeof buildTeamHistory>

export async function loadTeamLinks(): Promise<TeamLink[]> {
  const { data, error } = await supabaseAdmin
    .from('teams')
    .select('id, continues_team_id')
    .not('continues_team_id', 'is', null)
  if (error) throw new Error(`Failed to load team links: ${error.message}`)
  return (data ?? []) as TeamLink[]
}

export async function loadTeamHistory(teamId: string, isAdmin: boolean) {
  const links = await loadTeamLinks()
  const lineage = lineageOf(teamId, links)
  const [teams, changes, queued] = await Promise.all([
    supabaseAdmin
      .from('teams')
      .select(
        'id, name, tag, logo_path, approval_status, season:seasons!teams_season_id_fkey (name)'
      )
      .in('id', lineage),
    supabaseAdmin
      .from('team_identity_changes')
      .select('id, team_id, field, old_value, new_value, hidden, changed_at')
      .in('team_id', lineage),
    loadQueuedTeams(),
  ])
  const failed = teams.error ?? changes.error
  if (failed) throw new Error(`Failed to load team history: ${failed.message}`)

  return {
    ...buildTeamHistory(
      teamId,
      lineage,
      ((teams.data ?? []) as LineageTeamRow[]).filter((t) => isAdmin || !queued.has(t.id)),
      (changes.data ?? []) as IdentityChangeRow[],
      isAdmin
    ),
    continuesTeamId: links.find((l) => l.id === teamId)?.continues_team_id ?? null,
  }
}

/** Teams from other seasons that `teamId` could be the same team as, for the admin picker. */
export async function loadContinuesOptions(teamId: string, seasonId: string | null) {
  if (!seasonId) return []
  const { data, error } = await supabaseAdmin
    .from('teams')
    .select('id, name, tag, season_id, season:seasons!teams_season_id_fkey (name, starts_on)')
    .eq('approval_status', 'approved')
    .not('season_id', 'is', null)
    .order('name')
  if (error) throw new Error(`Failed to load teams: ${error.message}`)
  type Row = {
    id: string
    name: string
    tag: string | null
    season_id: string
    season: { name: string; starts_on: string | null } | null
  }
  const rows = (data ?? []) as unknown as Row[]
  const startsOn = rows.find((t) => t.id === teamId)?.season?.starts_on ?? null
  return rows
    .filter(
      (t) =>
        t.season_id !== seasonId &&
        !(startsOn && t.season?.starts_on && t.season.starts_on >= startsOn)
    )
    .toSorted((a, b) => (b.season?.starts_on ?? '').localeCompare(a.season?.starts_on ?? ''))
    .map((t) => ({
      value: t.id,
      label: `${t.name}${t.tag ? ` [${t.tag}]` : ''} · ${t.season?.name ?? 'Unknown season'}`,
    }))
}
