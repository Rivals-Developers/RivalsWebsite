import { mapArtNames } from '#lib/map-art.ts'
import { finishedVetoActions, type VetoRun } from '#lib/matches/veto.ts'
import { parseVetoLine } from '#lib/server/valorant/maps.ts'

/** Our own maps, so reading a veto log never waits on valorant-api.com. */
const localMaps = new Map(
  mapArtNames.map((name) => [name, { displayName: name, listViewIcon: '' }])
)

/**
 * The picked maps and decider, in play order, for choosing map art. A saved log line
 * with no map we have art for stays as its text, which shows a plain header.
 */
export function pickedMaps(match: {
  veto_run: VetoRun | null
  /** The veto log a captain or the Discord bot saved, when there was no veto on the site. */
  map_vetoes: string[] | null
}): string[] {
  const actions = finishedVetoActions(match.veto_run)
  if (actions)
    return actions.filter((a) => a.kind === 'pick' || a.kind === 'decider').map((a) => a.map)
  return (match.map_vetoes ?? [])
    .map((line) => parseVetoLine(line, localMaps))
    .filter((step) => step.action === 'pick' || step.action === 'decider')
    .map((step) => step.mapName ?? step.text)
}
