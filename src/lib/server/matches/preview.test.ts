import { describe, expect, it, vi } from 'vitest'
import type { GraphMapRow, GraphMatch, MatchGraph } from '#lib/server/compare/compute.ts'
import { buildMatchPreview, topAgents, type PreviewInput } from './preview'

vi.mock('#lib/supabase/admin.ts', () => ({ supabaseAdmin: {} }))

const match = (
  id: string,
  a: string,
  b: string,
  scoreA: number,
  scoreB: number,
  day: string
): GraphMatch => ({
  id,
  season_id: 's',
  team_a_id: a,
  team_b_id: b,
  winner_team_id: scoreA > scoreB ? a : b,
  team_a_score: scoreA,
  team_b_score: scoreB,
  scheduled_at: `2026-12-${day}T01:00:00Z`,
  stage: 'regular',
})
const row = (map: string, matchId: string, team: string, player: string, acs: number) =>
  ({
    match_map_id: map,
    match_id: matchId,
    team_id: team,
    profile_id: player,
    rounds: 20,
    acs,
    kills: 20,
    deaths: 10,
    assists: 0,
    adr: null,
    kast_pct: null,
    hs_pct: null,
    fk: 0,
    fd: 0,
  }) satisfies GraphMapRow

const graph: MatchGraph = {
  matches: [
    match('m1', 'T1', 'T2', 2, 1, '01'),
    match('m2', 'T3', 'T1', 2, 0, '08'),
    match('m3', 'T2', 'T3', 2, 0, '09'),
  ],
  maps: [
    { id: 'x1', match_id: 'm1', map_name: 'Bind', team_a_rounds: 13, team_b_rounds: 5 },
    { id: 'x2', match_id: 'm1', map_name: 'Ascent', team_a_rounds: 7, team_b_rounds: 13 },
    { id: 'x3', match_id: 'm1', map_name: 'Haven', team_a_rounds: 13, team_b_rounds: 10 },
    { id: 'x4', match_id: 'm2', map_name: 'Bind', team_a_rounds: 13, team_b_rounds: 2 },
  ],
  rows: [
    row('x1', 'm1', 'T1', 'steady', 220),
    row('x2', 'm1', 'T1', 'steady', 220),
    row('x3', 'm1', 'T1', 'steady', 220),
    row('x4', 'm2', 'T1', 'steady', 220),
    row('x1', 'm1', 'T1', 'one-map', 400),
    row('x1', 'm1', 'T1', 'left-team', 300),
  ],
  rosters: [],
}
const input: PreviewInput = {
  matchId: 'next',
  teamAId: 'T2',
  teamBId: 'T1',
  mapPool: ['Bind', 'Ascent', 'Lotus'],
  roster: [
    { teamId: 'T1', profileId: 'steady', name: 'Steady' },
    { teamId: 'T1', profileId: 'one-map', name: 'One map' },
  ],
  teamNames: new Map([
    ['T1', 'One'],
    ['T2', 'Two'],
    ['T3', 'Three'],
  ]),
}

const rec = (won: number, lost: number) => ({ won, lost, picks: 0, bans: 0 })

describe('buildMatchPreview', () => {
  const preview = buildMatchPreview(graph, input)!

  it('reads form from each team’s own side, latest first', () => {
    expect(preview.b.form).toEqual([
      { matchId: 'm2', opponent: 'Three', won: false, score: '0–2' },
      { matchId: 'm1', opponent: 'Two', won: true, score: '2–1' },
    ])
  })

  it('scores earlier meetings as team A – team B of this match', () => {
    expect(preview.meetings).toEqual([
      { matchId: 'm1', scheduledAt: '2026-12-01T01:00:00Z', scoreA: 1, scoreB: 2 },
    ])
  })

  it('lists only the maps in the pool, including ones nobody has played', () => {
    expect(preview.maps).toEqual([
      { map: 'Ascent', art: null, a: rec(1, 0), b: rec(0, 1) },
      { map: 'Bind', art: null, a: rec(0, 1), b: rec(1, 1) },
      { map: 'Lotus', art: null, a: rec(0, 0), b: rec(0, 0) },
    ])
  })

  it('counts each team’s picks and bans, but not this match’s own veto', () => {
    // Five maps in a best of 3: a pick and a ban each, then the decider.
    const veto = (id: string, a: string, b: string) => ({
      id,
      team_a_id: a,
      team_b_id: b,
      veto_run: {
        runId: id,
        bestOf: 3,
        pool: ['Bind', 'Ascent', 'Lotus', 'Haven', 'Split'],
        teamAId: a,
        teamBId: b,
        flippedAt: '2026-12-01T00:00:00Z',
        actions: [
          ['pick', a, 'Bind'],
          ['side', b, 'Bind'],
          ['pick', b, 'Ascent'],
          ['side', a, 'Ascent'],
          ['ban', a, 'Lotus'],
          ['ban', b, 'Haven'],
          ['decider', b, 'Split'],
          ['side', a, 'Split'],
        ].map(([kind, teamId, map], order) => ({
          order,
          kind,
          teamId,
          map,
          side: kind === 'side' ? 'Attacker' : null,
          byAdmin: false,
          auto: kind === 'decider',
        })),
      },
    })
    const counted = buildMatchPreview(graph, {
      ...input,
      vetoRuns: [veto('m1', 'T1', 'T2'), veto('m2', 'T1', 'T3'), veto('next', 'T2', 'T1')],
    })!
    expect([counted.a.vetoes, counted.b.vetoes]).toEqual([1, 2])
    const [ascent, bind, lotus] = counted.maps
    expect(ascent).toMatchObject({ a: { picks: 1, bans: 0 }, b: { picks: 0, bans: 0 } })
    expect(bind).toMatchObject({ a: { picks: 0, bans: 0 }, b: { picks: 2, bans: 0 } })
    expect(lotus).toMatchObject({ a: { picks: 0, bans: 0 }, b: { picks: 0, bans: 2 } })
  })

  it('leaves out players with too few maps and players no longer on the roster', () => {
    expect(preview.b.players.map((p) => p.name)).toEqual(['Steady'])
    expect(preview.b.players[0]).toMatchObject({ acs: 220, kd: 2, maps: 4 })
  })

  it('names each player’s most played agents first, three at most', () => {
    const rows = ['Jett', 'Omen Sova', 'Omen', 'Raze', null].map((agents) => ({
      profile_id: 'p',
      agents,
    }))
    expect(topAgents(rows).get('p')).toEqual(['Omen', 'Jett', 'Sova'])
  })

  it('has nothing to show before either team has played', () => {
    expect(buildMatchPreview({ ...graph, matches: [] }, input)).toBeNull()
  })

  it('never counts the match itself', () => {
    const again = buildMatchPreview(graph, { ...input, matchId: 'm1' })!
    expect(again.meetings).toEqual([])
    expect(again.b.players[0]!.maps).toBe(1)
  })
})
