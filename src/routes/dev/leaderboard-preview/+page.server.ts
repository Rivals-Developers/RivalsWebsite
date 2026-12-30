import { dev } from '$app/env'
import { error } from '@sveltejs/kit'
import type { PageServerLoad } from './$types'
import { buildPickemSlots, standardDoubleElim8Template } from '#lib/pickems.ts'
import {
  buildStageBrackets,
  currentStage,
  stageSlots,
  type StageMatchInput,
  type StageProgress,
} from '#lib/seasons/stage-brackets.ts'
import { sanitizeStandingsConfig } from '#lib/seasons/standingsZones.ts'

const PHASES = ['regular', 'stages', 'playoffs', 'late'] as const
type Phase = (typeof PHASES)[number]

const GROUPS = ['Group A', 'Group B', 'Group C', 'Group D']
// Four groups of six, listed in the order they finished.
const NAMES = [
  ['Night Owls', 'Copper Foxes', 'Static', 'Low Tide', 'Paper Tigers', 'Drift'],
  ['Red Canary', 'Harbor Kings', 'Moonshot', 'Gravel', 'Second Wind', 'Ivory'],
  ['Kingfishers', 'Blackout', 'Tundra', 'Velvet', 'Six Pack', 'Lanterns'],
  ['Ironwood', 'Skyline', 'Cinder', 'Wildcards', 'Parallax', 'Pinecones'],
]
const teams = NAMES.flatMap((names, g) =>
  names.map((name, i) => ({
    id: `t${g}${i}`,
    name,
    tag: name
      .replace(/[^A-Za-z]/g, '')
      .slice(0, 3)
      .toUpperCase(),
    logo_url: null,
    org: null,
    disbanded: false,
    group: GROUPS[g]!,
    stats: {
      rank: i + 1,
      points: 5 - i + (i < 3 ? 2 : 1),
      series_played: 5,
      series_wins: 5 - i,
      series_losses: i,
      maps_played: 10,
      map_wins: (5 - i) * 2,
      map_losses: i * 2,
      round_wins: 130 - i * 12,
      round_losses: 70 + i * 12,
      round_diff: 60 - i * 24,
      oog_wins: i < 3 ? 2 : 1,
      oog_losses: i < 3 ? 1 : 2,
      oog_points: i < 3 ? 2 : 1,
    },
  }))
)

const DAY = 86_400_000

/** Dev-only: the real /leaderboard page with invented results, at `?phase=`. */
export const load: PageServerLoad = async ({ url }) => {
  if (!dev) error(404)
  const phase = PHASES.find((p) => p === url.searchParams.get('phase')) ?? ('playoffs' as Phase)
  const now = Date.now()
  const at = (days: number) => new Date(now + days * DAY).toISOString()

  const matches: StageMatchInput[] = []
  /** Team A wins 2-1 when `won`; otherwise it is still to be played. */
  const add = (designation: string, a: string, b: string, days: number, won: boolean) =>
    matches.push({
      id: `m${matches.length}`,
      designation,
      status: won ? 'completed' : 'scheduled',
      teamAId: a,
      teamBId: b,
      scoreA: won ? 2 : null,
      scoreB: won ? 1 : null,
      winnerId: won ? a : null,
      at: at(days),
      forfeit: false,
      roundsA: won ? 34 : null,
      roundsB: won ? 28 : null,
    })

  const past = phase === 'playoffs' || phase === 'late'
  if (phase !== 'regular') {
    const shift = past ? -21 : 0
    for (const [s, name] of ['1-4 Swiss', '5-8 Swiss'].entries()) {
      add(`${name} R1`, `t0${s}`, `t3${s}`, -3 + shift, true)
      add(`${name} R1`, `t1${s}`, `t2${s}`, -2 + shift, true)
      add(`${name} R2`, `t0${s}`, `t1${s}`, 3 + shift, past)
      add(`${name} R2`, `t2${s}`, `t3${s}`, 4 + shift, past)
    }
    const third = [0, 1, 2, 3].map((g) => `t${g}2`)
    const fourth = [0, 1, 2, 3].map((g) => `t${g}3`)
    const low = [0, 1, 2, 3].flatMap((g) => [`t${3 - g}5`, `t${3 - g}4`])
    // Top seeds of the LCQ on alternating lines, so the bracket meets in the middle.
    const top = [0, 1, 2, 3].flatMap((i) => [third[i]!, fourth[3 - i]!])
    top.forEach((id, i) => add(`LCQ Round of 16 ${i + 1}`, id, low[i]!, -4 + i / 4 + shift, true))
    for (let i = 0; i < 4; i++)
      add(`LCQ Quarterfinal ${i + 1}`, top[i * 2]!, top[i * 2 + 1]!, 1 + i / 4 + shift, past)
    if (past) {
      add('LCQ Semifinal 1', third[0]!, third[1]!, -16, true)
      add('LCQ Semifinal 2', third[2]!, third[3]!, -16, true)
      add('LCQ Final', third[0]!, third[2]!, -13, true)
      add('Grudge Match', 't31', third[0]!, -10, true)
      Object.assign(matches.at(-1)!, { scoreA: 3, scoreB: 2 })
    }
  }
  const stageBrackets = buildStageBrackets(matches, { teamCount: teams.length })

  // Seeds as the stages above settle them.
  const seedIds = ['t00', 't10', 't20', 't30', 't01', 't11', 't21', 't31']
  const seedList = seedIds.map((teamId, i) => ({ seed: i + 1, teamId }))
  let bracket = null
  if (past) {
    const template = standardDoubleElim8Template()
    // Slot, winner side, and days from now.
    const played: Array<[string, 'a' | 'b', number]> = [
      ['ub_qf_1', 'a', -2],
      ['ub_qf_2', 'b', -1],
    ]
    if (phase === 'late')
      played.splice(
        0,
        2,
        ['ub_qf_1', 'a', -9],
        ['ub_qf_2', 'b', -9],
        ['ub_qf_3', 'a', -8],
        ['ub_qf_4', 'a', -8],
        ['lb_r1_1', 'a', -6],
        ['lb_r1_2', 'b', -6],
        ['ub_sf_1', 'a', -5],
        ['ub_sf_2', 'b', -5],
        ['lb_r2_1', 'b', -3],
        ['lb_r2_2', 'a', -3],
        ['ub_final', 'a', -2],
        ['lb_r3', 'b', -1]
      )
    const upcoming: Array<[string, number]> =
      phase === 'late'
        ? [
            ['lb_final', 1],
            ['grand_final', 3],
          ]
        : [
            ['ub_qf_3', 1],
            ['ub_qf_4', 2],
          ]
    const winners: Record<string, string> = {}
    const series: Record<
      string,
      { a: number | null; b: number | null; at: string | null; forfeit: boolean }
    > = {}
    for (const [key, side, days] of played) {
      const slot = buildPickemSlots({ seeds: seedList }, template, { picks: winners }).find(
        (s) => s.id === key
      )
      const winner = side === 'a' ? slot?.teamAId : slot?.teamBId
      if (!winner) throw new Error(`No teams yet in ${key}`)
      winners[key] = winner
      series[key] = {
        a: side === 'a' ? 2 : 1,
        b: side === 'a' ? 1 : 2,
        at: at(days),
        forfeit: false,
      }
    }
    for (const [key, days] of upcoming)
      series[key] = { a: null, b: null, at: at(days), forfeit: false }
    bracket = {
      slots: buildPickemSlots({ seeds: seedList }, template, { picks: winners }),
      teams: Object.fromEntries(teams.map((t) => [t.id, t])),
      matchIds: {},
      series,
    }
  }

  // The same steps as the real page's load.
  const progress: StageProgress[] = stageBrackets.map((stage) => ({
    key: stage.key,
    slots: stageSlots(stage),
  }))
  if (bracket)
    progress.push({
      key: 'playoffs',
      slots: bracket.slots.map((s) => ({
        winnerId: s.winnerId,
        at: bracket.series[s.id]?.at ?? null,
      })),
    })

  const stars = ['t00', 't11', 't20', 't31', 't10']
  return {
    phase,
    phases: PHASES,
    leaderboard: {
      rows: teams,
      groups: GROUPS,
      seeds: bracket ? Object.fromEntries(seedList.map((s) => [s.teamId, s.seed])) : {},
      batch: { display_name: 'Preview', as_of_date: at(past ? -28 : -7).slice(0, 10) },
      season: { id: 'preview', name: 'Season 5', showPoints: true, showOutOfGroup: true },
      zones: sanitizeStandingsConfig({
        zones: [
          { id: 'upper', label: '1-4 Swiss', tone: 'green', from: 1, to: 1 },
          { id: 'lower', label: '5-8 Swiss', tone: 'blue', from: 2, to: 2 },
          { id: 'lcq', label: 'LCQ', tone: 'amber', from: 3, to: 6 },
        ],
      }),
      bracket,
      stageBrackets,
      currentStage: currentStage(progress, now),
      archived: null,
      upcoming: null,
      myTeam: null,
      weeklyPerformers: {
        from: now - 3 * DAY,
        to: now + 4 * DAY,
        weekOf: 'preview week',
        players: stars.map((id, i) => ({
          key: `p${i}`,
          profileId: null,
          name: `Player ${i + 1}`,
          avatarUrl: null,
          team: teams.find((t) => t.id === id)!,
          matchId: 'preview',
          mapName: ['Ascent', 'Lotus', 'Haven', 'Split', 'Bind'][i]!,
          rounds: 22,
          acs: 342 - i * 14,
          kills: 28 - i,
          deaths: 14 + i,
          assists: 5 + i,
          adr: 198 - i * 7,
          kast: 82 - i * 2,
          fk: 6 - i,
        })),
      },
      viewer: { isAdmin: false },
    },
  }
}
