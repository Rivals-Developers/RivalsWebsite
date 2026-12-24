import type { VetoActionRow, VetoKind, VetoSide, vetoView } from '#lib/matches/veto.ts'

export type VetoTeam = { id: string; name: string; logo: string | null; tag: string | null }
export type VetoTimelineStep = {
  kind: VetoKind
  map: string | null
  name: string | null
  logo: string | null
  teamIndex: number
  tag: string | null
  action: string
  result: string | null
  admin: boolean
}
export const SIDE_LABEL: Record<VetoSide, string> = { Attacker: 'Attack', Defender: 'Defense' }

export function teamAbbreviation(name: string | null, tag?: string | null) {
  if (tag?.trim()) return tag.trim()
  const words = name?.match(/[\p{L}\p{N}]+/gu) ?? []
  if (words.length <= 1)
    return Array.from(words[0] ?? name ?? '')
      .slice(0, 3)
      .join('')
      .toUpperCase()
  return words
    .map((word) => Array.from(word)[0])
    .join('')
    .toUpperCase()
}

/** Where the panel reads and sends the veto; a `channel` means a live match on Realtime. */
export type VetoTransport = { url: string; headers?: Record<string, string>; channel?: string }

/**
 * Every step of the veto, for the strip and the timeline: who acts, what the
 * turn asks for, and what it ended as. `withMap` names the map on side results.
 */
export function vetoTimelineSteps(
  v: ReturnType<typeof vetoView>,
  teams: VetoTeam[],
  withMap: boolean
): VetoTimelineStep[] {
  let mapSlot = 0
  return v.turns.map((turn, order) => {
    if (turn.kind === 'pick' || turn.kind === 'decider') mapSlot++
    const a: VetoActionRow | undefined = v.actions[order]
    const actingId = a && turn.kind !== 'decider' ? a.teamId : v.slotTeam(turn.team)
    const teamIndex = teams.findIndex((t) => t.id === actingId)
    const sideTarget =
      v.actions[order - 1]?.map ??
      (v.turns[order - 1]?.kind === 'decider' ? 'the decider' : `Map ${mapSlot}`)
    const action =
      turn.kind === 'ban'
        ? 'Ban a map'
        : turn.kind === 'pick'
          ? `Pick map ${mapSlot}`
          : turn.kind === 'side'
            ? `Choose a starting side for ${sideTarget}`
            : 'Decider'
    const result = !a
      ? null
      : a.kind === 'side'
        ? withMap
          ? `${SIDE_LABEL[a.side as VetoSide]} on ${a.map}`
          : SIDE_LABEL[a.side as VetoSide]
        : a.kind === 'decider'
          ? `${a.map} is the decider`
          : `${a.kind === 'ban' ? 'Banned' : 'Picked'} ${a.map}`
    return {
      kind: turn.kind,
      map: a?.map ?? null,
      name: teams[teamIndex]?.name ?? null,
      teamIndex,
      logo: teams[teamIndex]?.logo ?? null,
      tag: teams[teamIndex]?.tag ?? null,
      action,
      result,
      admin: !!a?.byAdmin,
    }
  })
}

type NameOf = (teamId: string) => string | null

/** One stored step as a sentence, for the screen-reader announcement. */
export function vetoActionSentence(a: VetoActionRow, nameOf: NameOf) {
  if (a.kind === 'side') return `${nameOf(a.teamId)} starts on ${SIDE_LABEL[a.side as VetoSide]}.`
  if (a.kind === 'decider') return `${a.map} is the decider.`
  return `${nameOf(a.teamId)} ${a.kind === 'ban' ? 'banned' : 'picked'} ${a.map}.`
}

/** The admin undo button's label for the step it would take back. */
export function undoStepLabel({ kind, map, side, teamId }: VetoActionRow, nameOf: NameOf) {
  const actor = nameOf(teamId)
  if (kind === 'side' && side) return `Undo ${SIDE_LABEL[side]} for ${actor} on ${map}`
  return `Undo ${actor}'s ${map} ${kind}`
}
