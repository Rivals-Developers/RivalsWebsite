import { error } from '@sveltejs/kit'
import { reduceVeto, VETO_CONFLICT, type VetoCommand, type VetoState } from '#lib/matches/veto.ts'

const TEAMS: [string, string] = ['demo-a', 'demo-b']

// The dev demo runs the match veto's rules on a snapshot kept in memory.
let state: VetoState & { veto: NonNullable<VetoState['veto']> } = {
  revision: 0,
  veto: {
    bestOf: 3,
    pool: ['Ascent', 'Bind', 'Haven', 'Icebox', 'Lotus', 'Pearl', 'Split'],
    notice: null,
    prep: { ready: [], standIns: {}, coinWinnerId: null },
    run: null,
  },
}

export function getDemoVeto() {
  return state
}

/** `viewer` is 'admin' or the demo team id the page is viewing as. */
export function updateDemoVeto(cmd: VetoCommand, viewer: string) {
  if (cmd.revision !== state.revision) throw error(409, VETO_CONFLICT)
  const isAdmin = viewer === 'admin'
  const actor = { teamId: isAdmin ? null : viewer, captainTeamId: null, isAdmin }
  const result = reduceVeto(state.veto, cmd, actor, TEAMS)
  if ('error' in result) throw error(result.status, result.error)
  state = { revision: state.revision + 1, veto: result.veto }
  return state
}
