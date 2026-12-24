import { error } from '@sveltejs/kit'

import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { resolveVetoPool } from '#lib/seasons/mapPool.ts'
import { captainTeamForMatch } from '#lib/server/matches/reports.ts'
import { loadMatchVetoMetadata, writeMatchVetoMetadata } from '#lib/server/matches/veto-metadata.ts'
import {
  finishedVetoActions,
  importedVetoLines,
  reduceVeto,
  VETO_CONFLICT,
  vetoPrep,
  vetoTurns,
  type VetoActor,
  type VetoCommand,
  type VetoRun,
  type VetoSnapshot,
} from '#lib/matches/veto.ts'

export type VetoMatch = {
  id: string
  status: string
  team_a_id: string
  team_b_id: string
  season: { metadata: Record<string, unknown> | null } | null
  best_of: number
  scheduled_at: string | null
  metadata: Record<string, unknown> | null
  veto_run: VetoRun | null
  veto_prep: unknown
  veto_revision: number
}

const select =
  'id, status, approval_status, team_a_id, team_b_id, best_of, scheduled_at, metadata, veto_run, veto_prep, veto_revision, season:seasons!matches_season_id_fkey (metadata)'

export async function loadVetoMatch(matchId: string): Promise<VetoMatch> {
  const { data, error: failure } = await supabaseAdmin
    .from('matches')
    .select(select)
    .eq('id', matchId)
    .maybeSingle()
    .overrideTypes<VetoMatch & { approval_status: string }, { merge: false }>()
  // shortcut: 42703 = the veto columns aren't migrated yet; drop once the veto migrations are live.
  if (failure?.code === '42703') throw error(503, 'The live veto is unavailable')
  if (failure) throw error(500, 'Failed to load the match veto')
  if (!data || data.approval_status !== 'approved') throw error(404, 'Match not found')
  return data
}

/** The two teams, while the veto can still change; null once it is closed. */
function canOpen(match: VetoMatch): [string, string] | null {
  const { team_a_id: a, team_b_id: b, status } = match
  return status === 'completed' || status === 'cancelled' ? null : [a, b]
}

/** Legacy logs own the board until cleared. A run uses its original pool. */
function currentSnapshot(match: VetoMatch): VetoSnapshot | null {
  const run = match.veto_run
  if (!run && importedVetoLines(match.metadata).length > 0) return null
  const prep = vetoPrep(match.veto_prep)
  if (run) {
    const notice = match.scheduled_at ? null : 'The veto resumes once the match is scheduled.'
    return { bestOf: run.bestOf, pool: run.pool, notice, prep, run }
  }
  const pool = resolveVetoPool(match.season?.metadata)
  const bestOf = match.best_of
  const turns = vetoTurns(bestOf, pool.length)
  const notice = !match.scheduled_at
    ? 'The veto opens once the match is scheduled.'
    : pool.length === 0
      ? "The season has no maps in rotation yet. An admin sets the pool in the season's settings."
      : 'error' in turns
        ? `${turns.error}. An admin needs to change the format or the season's map pool.`
        : null
  return { bestOf, pool, notice, prep, run: null }
}

/** The veto as viewers see it. It never opens on read: the ready check starts it. */
export function loadVeto(match: VetoMatch) {
  const veto = canOpen(match) ? currentSnapshot(match) : null
  const completed = finishedVetoActions(match.veto_run)
  return {
    revision: match.veto_revision,
    veto,
    completed,
    legacy: veto?.run || completed ? [] : importedVetoLines(match.metadata),
  }
}

/**
 * The team a profile vetoes for in this match: its captain, or the stand-in
 * named for this match. `captain` is set only for a real captain, who alone
 * (with admins) can name a stand-in.
 */
export async function vetoActorFor(profileId: string, match: VetoMatch) {
  const captain = await captainTeamForMatch(profileId, match)
  const standIns = vetoPrep(match.veto_prep).standIns
  const assigned = [match.team_a_id, match.team_b_id].find((id) => standIns[id] === profileId)
  const standIn = !captain && assigned && (await onRoster(profileId, assigned)) ? assigned : null
  return { teamId: captain ?? standIn, captainTeamId: captain }
}

async function onRoster(profileId: string, teamId: string) {
  const { data, error: failure } = await supabaseAdmin
    .from('team_memberships')
    .select('profile_id')
    .eq('profile_id', profileId)
    .eq('team_id', teamId)
    .eq('is_active', true)
    .is('left_at', null)
    .limit(1)
  if (failure) throw error(500, 'Failed to check the roster')
  return (data ?? []).length > 0
}

/** Active players of both teams, for the stand-in picker. */
export async function loadVetoRosters(match: VetoMatch) {
  const { data, error: failure } = await supabaseAdmin
    .from('team_memberships')
    .select('team_id, profile_id, player_name, profiles (display_name)')
    .in('team_id', [match.team_a_id, match.team_b_id])
    .eq('is_active', true)
    .is('left_at', null)
  if (failure) throw error(500, 'Failed to load the rosters')
  const rosters: Record<string, { id: string; name: string }[]> = {}
  for (const row of data ?? []) {
    if (!row.profile_id) continue
    const profile = row.profiles as { display_name?: string | null } | null
    ;(rosters[String(row.team_id)] ??= []).push({
      id: String(row.profile_id),
      name: row.player_name ?? profile?.display_name ?? 'Player',
    })
  }
  return rosters
}

export async function changeVeto(match: VetoMatch, command: VetoCommand, actor: VetoActor) {
  const teams = canOpen(match)
  if (!teams) throw error(409, 'The veto is closed.')
  if (command.revision !== match.veto_revision) throw error(409, VETO_CONFLICT)
  const before = currentSnapshot(match)
  if (!before) throw error(409, 'This match already has a veto log.')

  const result = reduceVeto(before, command, actor, teams)
  if ('error' in result) throw error(result.status, result.error)
  if (command.op === 'standin' && command.profileId) {
    if (!(await onRoster(command.profileId, command.teamId)))
      throw error(400, 'The stand-in must be on the team roster.')
  }

  const { veto, audit } = result
  const state = loadVeto({ ...match, veto_run: veto.run, veto_prep: veto.prep })
  const { data, error: failure } = await supabaseAdmin
    .from('matches')
    .update({ veto_run: veto.run, veto_prep: veto.prep })
    .eq('id', match.id)
    .eq('veto_revision', match.veto_revision)
    .eq('approval_status', 'approved')
    .select('veto_revision')
    .maybeSingle()
  if (failure) throw error(500, 'Failed to save the veto')
  if (!data) throw error(409, VETO_CONFLICT)

  return { state: { ...state, revision: data.veto_revision }, audit }
}

type VetoImportState = {
  source: 'site' | 'legacy'
  lines: string[]
  metadata: Record<string, unknown> | null
  revision: number | null
}

export async function loadVetoImportState(matchId: string): Promise<VetoImportState | null> {
  const current = await loadMatchVetoMetadata(matchId, 'Failed to load the imported veto')
  if (!current) return null
  const { run, metadata, revision } = current
  return {
    source: run ? 'site' : 'legacy',
    lines: importedVetoLines(metadata),
    metadata,
    revision,
  }
}

export async function updateImportedVeto(
  matchId: string,
  expected: VetoImportState,
  lines: string[]
) {
  if (expected.source === 'site') return false
  return writeMatchVetoMetadata(matchId, expected, lines)
}
