/**
 * The in-site VCT map veto (docs/map-veto-design.md). Pure, shared by the
 * server, which enforces every step, and the match page panel, which draws it.
 *
 * The coin-flip winner chooses the first acting team. Slots A and B follow
 * the turn order; each map pick and decider is followed by a side turn.
 */

export type VetoKind = 'ban' | 'pick' | 'decider' | 'side'
export type VetoSide = 'Attacker' | 'Defender'
type VetoSlot = 'A' | 'B'
type VetoTurn = { kind: VetoKind; team: VetoSlot | null }

import type { VetoCommand } from './vetoCommand'

/** One action in the stored veto run. */
export type VetoActionRow = {
  order: number
  kind: VetoKind
  /** The team that acted; on an auto-filled decider, the team whose step left one map. */
  teamId: string
  /** The map banned or picked; on a side step, the map the side is for. */
  map: string
  side: VetoSide | null
  byAdmin: boolean
  /** The decider, filled in by the server once one map is left. */
  auto: boolean
}

export type VetoRun = {
  runId: string
  bestOf: number
  pool: string[]
  teamAId: string
  teamBId: string
  flippedAt: string
  actions: VetoActionRow[]
}

/** Ready check, coin flip and stand-ins, stored in matches.veto_prep. */
export type VetoPrep = {
  /** Teams whose captain has readied up; the flip runs once both have. */
  ready: string[]
  /** Team id -> profile id of the player captaining this match's veto. */
  standIns: Record<string, string>
  /** The coin flip winner, who then chooses the first acting team. */
  coinWinnerId: string | null
}

/**
 * The veto as the panel draws it. `run` is null until the coin flip winner
 * chooses the first actor; while it is set, `bestOf` and `pool` are the run's.
 */
export type VetoSnapshot = {
  bestOf: number
  pool: string[]
  notice: string | null
  prep: VetoPrep
  run: VetoRun | null
}

export const VETO_CONFLICT = 'The veto changed. Review the current step and try again.'

const isStringRecord = (x: unknown): x is Record<string, string> =>
  !!x && typeof x === 'object' && Object.values(x).every((v) => typeof v === 'string')

export function vetoPrep(raw: unknown): VetoPrep {
  const p = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  return {
    ready: Array.isArray(p.ready) ? p.ready.filter((id) => typeof id === 'string') : [],
    standIns: isStringRecord(p.standIns) ? p.standIns : {},
    coinWinnerId: typeof p.coinWinnerId === 'string' ? p.coinWinnerId : null,
  }
}

/** Toggle a team's ready mark; `start` once both teams are ready. */
export function readyStep(ready: string[], teamId: string, on: boolean, teams: [string, string]) {
  const next = on ? [...new Set([...ready, teamId])] : ready.filter((id) => id !== teamId)
  return { ready: next, start: teams.every((id) => next.includes(id)) }
}

export type VetoState = {
  revision: number
  veto: VetoSnapshot | null
}

export type { VetoChoice, VetoCommand } from './vetoCommand'

export function importedVetoLines(metadata: Record<string, unknown> | null | undefined) {
  const lines = metadata?.map_vetoes
  return Array.isArray(lines)
    ? lines.filter((line): line is string => typeof line === 'string')
    : []
}

export function finishedVetoActions(run: VetoRun | null) {
  return run && vetoView({ ...run, notice: null, run }).done ? run.actions : null
}

type Step = { kind: 'ban' | 'pick' | 'decider'; team: VetoSlot | null; sideBy: VetoSlot | null }
const ban = (team: VetoSlot): Step => ({ kind: 'ban', team, sideBy: null })
/** Team `team` picks, the other team chooses the side. */
const pick = (team: VetoSlot): Step => ({ kind: 'pick', team, sideBy: team === 'A' ? 'B' : 'A' })
const decider: Step = { kind: 'decider', team: null, sideBy: 'A' }

// 7-map VCT orders.
const BASE: Record<number, Step[]> = {
  1: [ban('A'), ban('B'), ban('A'), ban('B'), ban('A'), ban('B'), decider],
  3: [ban('A'), ban('B'), pick('A'), pick('B'), ban('A'), ban('B'), decider],
  5: [ban('A'), ban('B'), pick('A'), pick('B'), pick('A'), pick('B'), decider],
}

/**
 * Every turn for (bestOf, poolSize). Maps beyond 7 add alternating bans at the
 * start, ending with Team B so no team bans twice in a row; fewer than 7 drop
 * the earliest bans.
 */
export function vetoTurns(
  bestOf: number,
  poolSize: number
): { turns: VetoTurn[] } | { error: string } {
  const base = BASE[bestOf]
  if (!base) return { error: `No veto order for BO${bestOf}` }
  let steps = [...base]
  const extra = poolSize - 7
  if (extra > 0) {
    const lead = Array.from({ length: extra }, (_, i) => ban((extra - 1 - i) % 2 ? 'A' : 'B'))
    steps = [...lead, ...steps]
  }
  for (let i = 0; i < -extra; i++) {
    const k = steps.findIndex((s) => s.kind === 'ban')
    if (k < 0) return { error: `Map pool too small for BO${bestOf}` }
    steps.splice(k, 1)
  }
  const turns: VetoTurn[] = []
  for (const s of steps) {
    turns.push({ kind: s.kind, team: s.team })
    if (s.sideBy) turns.push({ kind: 'side', team: s.sideBy })
  }
  return { turns }
}

type VetoBoard = Pick<VetoSnapshot, 'bestOf' | 'pool' | 'notice' | 'run'>

export function vetoView(snap: VetoBoard) {
  const t = vetoTurns(snap.bestOf, snap.pool.length)
  const turns = 'turns' in t ? t.turns : []
  const run = snap.run
  const actions = run?.actions ?? []
  const open = !!run && !snap.notice && turns.length > 0
  const used = new Set(actions.filter((a) => a.kind !== 'side').map((a) => a.map))
  const remaining = snap.pool.filter((m) => !used.has(m))
  const slotTeam = (slot: VetoSlot | null) =>
    slot === 'A' ? (run?.teamAId ?? null) : slot === 'B' ? (run?.teamBId ?? null) : null
  const order = actions.length
  const current =
    open && order < turns.length
      ? { ...turns[order], order, teamId: slotTeam(turns[order].team) }
      : null
  const bans = { A: 0, B: 0 }
  for (const x of turns) if (x.kind === 'ban' && x.team) bans[x.team]++
  return {
    error: 'error' in t ? t.error : null,
    turns,
    actions,
    open,
    current,
    remaining,
    done: open && order === turns.length,
    bans,
    slotTeam,
  }
}

const withActions = <T extends VetoBoard>(snap: T, actions: VetoActionRow[]): T => ({
  ...snap,
  run: snap.run && { ...snap.run, actions },
})

// A decider is followed by a side turn, so at most one row is automatic.
function autoRows(snap: VetoBoard, teamId: string): VetoActionRow[] {
  const { current, remaining } = vetoView(snap)
  if (current?.kind !== 'decider' || remaining.length !== 1) return []
  return [
    {
      order: current.order,
      kind: 'decider',
      teamId,
      map: remaining[0],
      side: null,
      byAdmin: false,
      auto: true,
    },
  ]
}

/** Rows to store when the veto opens: only a decider when the pool leaves no choice. */
export function openingRows(snap: VetoBoard): VetoActionRow[] {
  return snap.run ? autoRows(snap, snap.run.teamAId) : []
}

/**
 * Check one step against the turn order and return the rows to store, the
 * step plus any decider it leaves. `teamId` is the acting team: an admin acts
 * as whichever team's turn it is.
 */
export function vetoStep(
  snap: VetoBoard,
  input: { order: number; map?: string | null; side?: string | null },
  actor: { teamId: string | null; isAdmin: boolean }
): { rows: VetoActionRow[] } | { error: string } {
  const v = vetoView(snap)
  if (!v.open) return { error: snap.notice ?? v.error ?? 'The veto is not open.' }
  const cur = v.current
  if (!cur || !cur.teamId) return { error: 'The veto is already complete.' }
  if (input.order !== cur.order)
    return { error: 'Someone already took this step. The veto has been refreshed.' }
  if (!actor.isAdmin && actor.teamId !== cur.teamId) return { error: "It's not your team's turn." }

  let map: string
  let side: VetoSide | null = null
  if (cur.kind === 'side') {
    if (input.side !== 'Attacker' && input.side !== 'Defender')
      return { error: 'Choose Attack or Defense.' }
    side = input.side
    map = v.actions[v.actions.length - 1].map
  } else {
    if (!input.map || !v.remaining.includes(input.map))
      return { error: `${input.map ?? 'That map'} is unavailable. Choose a remaining map.` }
    map = input.map
  }
  const row: VetoActionRow = {
    order: cur.order,
    kind: cur.kind,
    teamId: cur.teamId,
    map,
    side,
    byAdmin: actor.isAdmin && actor.teamId !== cur.teamId,
    auto: false,
  }
  const actions = [...v.actions, row]
  return { rows: [row, ...autoRows(withActions(snap, actions), cur.teamId)] }
}

export type VetoActor = { teamId: string | null; captainTeamId: string | null; isAdmin: boolean }
type VetoAudit = { actionType: string; details: Record<string, unknown> }
type VetoResult =
  { veto: VetoSnapshot; audit: VetoAudit | null } | { status: number; error: string }

const coin = <T>(pair: [T, T]) => pair[crypto.getRandomValues(new Uint8Array(1))[0] & 1]

/**
 * Apply one command to the veto. The match API and the dev demo both run this;
 * they differ only in where the snapshot is stored and how the revision is
 * checked. `teams` are the match's two team ids.
 */
export function reduceVeto(
  snap: VetoSnapshot,
  cmd: VetoCommand,
  actor: VetoActor,
  teams: [string, string]
): VetoResult {
  const fail = (status: number, error: string) => ({ status, error })
  const ok = (veto: VetoSnapshot, audit: VetoAudit | null = null) => ({ veto, audit })
  const withPrep = (prep: Partial<VetoPrep>) => ({ ...snap, prep: { ...snap.prep, ...prep } })
  /** An admin acting for a team they don't captain, which the audit log records. */
  const actsFor = (teamId: string) => actor.isAdmin && actor.teamId !== teamId
  const { prep, run } = snap

  switch (cmd.op) {
    case 'standin': {
      if (!teams.includes(cmd.teamId)) return fail(400, 'That team is not in this match.')
      const captain = actor.captainTeamId === cmd.teamId
      if (!captain && !actor.isAdmin)
        return fail(403, "Only the team's captain or an admin can name a stand-in.")
      const standIns = { ...prep.standIns }
      if (cmd.profileId) standIns[cmd.teamId] = cmd.profileId
      else delete standIns[cmd.teamId]
      return ok(
        withPrep({ standIns }),
        captain ? null : { actionType: 'match_veto_standin', details: { ...cmd } }
      )
    }

    case 'ready':
    case 'flip':
    case 'first': {
      if (run) return fail(409, 'The veto has already started.')
      if (snap.notice) return fail(409, snap.notice)
      if (cmd.op === 'ready') {
        if (prep.coinWinnerId) return fail(409, 'The coin has already been flipped.')
        if (!teams.includes(cmd.teamId)) return fail(400, 'That team is not in this match.')
        if (!actor.isAdmin && actor.teamId !== cmd.teamId)
          return fail(403, 'Only your own team can be readied.')
        const step = readyStep(prep.ready, cmd.teamId, cmd.ready, teams)
        return ok(
          withPrep({ ready: step.ready, coinWinnerId: step.start ? coin(teams) : null }),
          actsFor(cmd.teamId) ? { actionType: 'match_veto_admin_ready', details: { ...cmd } } : null
        )
      }
      if (cmd.op === 'flip') {
        if (!actor.isAdmin) return fail(403, 'Only admins can flip the coin without a ready check.')
        if (prep.coinWinnerId) return fail(409, 'The coin has already been flipped.')
        return ok(withPrep({ ready: [...teams], coinWinnerId: coin(teams) }), {
          actionType: 'match_veto_force_start',
          details: { ready: prep.ready },
        })
      }
      if (!prep.coinWinnerId) return fail(409, 'The coin has not been flipped yet.')
      if (!actor.isAdmin && actor.teamId !== prep.coinWinnerId)
        return fail(403, 'Only the coin flip winner chooses who acts first.')
      const first = cmd.firstTeamId
      if (!teams.includes(first)) return fail(400, 'Choose who acts first.')
      const order = vetoTurns(snap.bestOf, snap.pool.length)
      const openingSlot = 'turns' in order ? order.turns.find((turn) => turn.team)?.team : 'A'
      const other = teams.find((id) => id !== first)!
      const opened: VetoSnapshot = {
        ...withPrep({ ready: [] }),
        run: {
          runId: crypto.randomUUID(),
          bestOf: snap.bestOf,
          pool: snap.pool,
          teamAId: openingSlot === 'B' ? other : first,
          teamBId: openingSlot === 'B' ? first : other,
          flippedAt: new Date().toISOString(),
          actions: [],
        },
      }
      return ok(
        withActions(opened, openingRows(opened)),
        actsFor(prep.coinWinnerId)
          ? { actionType: 'match_veto_admin_first', details: { firstTeamId: first } }
          : null
      )
    }

    case 'act':
    case 'undo':
    case 'reset': {
      if (!run) return fail(409, 'The veto has not started yet.')
      if (cmd.runId !== run.runId) return fail(409, VETO_CONFLICT)

      if (cmd.op === 'act') {
        const step = vetoStep(snap, { ...cmd.choice, order: run.actions.length }, actor)
        if ('error' in step) return fail(409, step.error)
        return ok(
          withActions(snap, [...run.actions, ...step.rows]),
          step.rows[0].byAdmin
            ? { actionType: 'match_veto_admin_step', details: { step: step.rows[0] } }
            : null
        )
      }

      if (!actor.isAdmin) return fail(403, 'Only admins can undo or reset the veto.')
      if (cmd.op === 'undo') {
        const step = run.actions.findLast((action) => !action.auto)
        if (!step) return fail(400, 'Nothing to undo.')
        return ok(withActions(snap, run.actions.slice(0, step.order)), {
          actionType: 'match_veto_undo',
          details: { step },
        })
      }
      // Back to the ready check: the next run needs both teams ready and a new flip.
      return ok(
        { ...withPrep({ ready: [], coinWinnerId: null }), run: null },
        { actionType: 'match_veto_reset', details: { steps: run.actions.length } }
      )
    }
  }
}
