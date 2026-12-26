import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createClient } from '@supabase/supabase-js'

const http = vi.hoisted(() => ({
  requests: [] as URL[],
  tables: {} as Record<string, Array<Record<string, unknown>>>,
  rpcs: {} as Record<string, unknown>,
}))

const tableOf = (url: URL) => url.pathname.split('/').at(-1)!

// The real query builder over a stubbed fetch that applies `in`, `is`, `or` and RPC stubs.
vi.mock('#lib/supabase/admin.ts', () => ({
  supabaseAdmin: createClient('http://db.test', 'key', {
    global: {
      fetch: async (input) => {
        const url = new URL(String(input))
        http.requests.push(url)
        if (url.pathname.includes('/rpc/')) {
          const fn = tableOf(url)
          if (fn in http.rpcs) return Response.json(http.rpcs[fn])
          return Response.json({ message: 'not found' }, { status: 404 })
        }
        let rows = http.tables[tableOf(url)] ?? []
        for (const [column, filter] of url.searchParams) {
          const ids = /^in\.\((.*)\)$/.exec(filter)?.[1]?.split(',')
          if (ids) rows = rows.filter((row) => ids.includes(String(row[column])))
          if (filter === 'is.null') rows = rows.filter((row) => row[column] == null)
        }
        if (tableOf(url) === 'matches')
          rows = rows.map((m) => ({
            ...m,
            match_maps: http.tables.match_maps.filter((x) => x.match_id === m.id),
          }))
        const or = url.searchParams.get('or')
        if (or && tableOf(url) === 'matches')
          rows = rows.filter((m) => or.includes(`${m.team_a_id}`) || or.includes(`${m.team_b_id}`))
        return Response.json(rows)
      },
    },
  }),
}))

const match = (id: string, a: string, b: string) => ({
  id,
  season_id: 's1',
  team_a_id: a,
  team_b_id: b,
  winner_team_id: a,
  team_a_score: 2,
  team_b_score: 0,
  scheduled_at: `2026-01-0${id.at(-1)}T00:00:00Z`,
  stage: null,
  designation: null,
})
const map = (id: string, matchId: string, is_voided = false) => ({
  id,
  match_id: matchId,
  map_name: 'Ascent',
  team_a_rounds: 13,
  team_b_rounds: 7,
  is_voided,
})
const row = (mapId: string, team: string, profile_id: string | null, matchId = 'm1') => ({
  id: Math.floor(Math.random() * 1e9),
  match_id: matchId,
  match_map_id: mapId,
  team_id: team,
  profile_id,
  player_name: `${team}-player`,
  puuid: null,
  rounds: 20,
  acs: 200,
  kills: 20,
  deaths: 10,
  agents: 'Jett',
})

describe('loadTeamGraph', () => {
  let graph: typeof import('./graph')
  let compareTeams: typeof import('./compute').compareTeams

  beforeEach(async () => {
    http.requests = []
    http.rpcs = {}
    http.tables = {
      matches: [
        match('m1', 'team-a', 'team-b'),
        match('m2', 'team-c', 'team-a'),
        match('m3', 'team-c', 'team-d'),
      ],
      match_maps: [map('x1', 'm1'), map('x2', 'm2'), map('x3', 'm3'), map('x4', 'm1', true)],
      player_match_map_stats: [
        row('x1', 'team-a', 'p1', 'm1'),
        row('x1', 'team-b', 'p2', 'm1'),
        row('x2', 'team-a', 'p1', 'm2'),
        row('x2', 'team-c', 'p3', 'm2'),
        row('x3', 'team-d', 'p4', 'm3'),
        row('x4', 'team-a', 'p1', 'm1'),
      ],
      profiles: [{ id: 'p5', display_name: 'team-b-player' }],
    }
    vi.resetModules()
    graph = await import('./graph')
    ;({ compareTeams } = await import('./compute'))
  })

  it('compares two teams the same as the whole league does, from their matches only', async () => {
    const teams = ['team-a', 'team-b']
    const own = await graph.loadTeamGraph(teams)
    expect(own.matches.map((m) => m.id)).toEqual(['m1', 'm2'])
    // Team C's row and the voided map's are not part of the comparison.
    expect(own.rows.map((r) => [r.match_id, r.profile_id])).toEqual([
      ['m1', 'p1'],
      ['m1', 'p2'],
      ['m2', 'p1'],
    ])
    expect(own.maps.map((m) => m.id)).toEqual(['x1', 'x2'])
    expect(own.agents).toHaveLength(4)
    expect(http.requests.map(tableOf).sort()).toEqual(['matches', 'player_match_map_stats'])
    expect(compareTeams(teams, own)).toEqual(compareTeams(teams, await graph.loadMatchGraph()))
  })

  it('still finds the player behind a row imported before they had a profile', async () => {
    http.tables.player_match_map_stats = [row('x1', 'team-b', null)]
    const { rows } = await graph.loadTeamGraph(['team-a', 'team-b'])
    expect(rows.map((r) => r.profile_id)).toEqual(['p5'])
  })

  it('reads nothing more for teams that have not played, and remembers the answer', async () => {
    http.tables.matches = []
    http.tables.player_match_map_stats = []
    await graph.loadTeamGraph(['team-a', 'team-b'])
    await graph.loadTeamGraph(['team-b', 'team-a'])
    expect(http.requests).toHaveLength(2)
  })
})

describe('loadPlayerGraph', () => {
  let graph: typeof import('./graph')
  let comparePlayers: typeof import('./compute').comparePlayers

  beforeEach(async () => {
    http.requests = []
    http.rpcs = { matches_having_map_stats: [{ match_id: 'm2' }] }
    http.tables = {
      matches: [
        match('m1', 'team-a', 'team-b'),
        match('m2', 'team-a', 'team-b'),
        match('m3', 'team-a', 'team-b'),
        match('m4', 'team-c', 'team-d'),
      ],
      match_maps: [map('x1', 'm1'), map('x2', 'm2')],
      player_match_map_stats: [
        row('x1', 'team-a', 'p1', 'm1'),
        row('x1', 'team-b', 'p2', 'm1'),
        // m2 has map stats for other players (p1/p2 sat on the bench), m3 has none (roster fallback).
        row('x2', 'team-a', 'p3', 'm2'),
        row('x2', 'team-b', 'p4', 'm2'),
      ],
      team_memberships: [
        { id: 1, team_id: 'team-a', profile_id: 'p1', joined_at: null, left_at: null },
        { id: 2, team_id: 'team-b', profile_id: 'p2', joined_at: null, left_at: null },
        { id: 3, team_id: 'team-c', profile_id: 'p3', joined_at: null, left_at: null },
      ],
      player_directory: [
        { profile_id: 'p1', display_name: null, riot_name: null, puuids: [], riot_ids: [] },
        { profile_id: 'p2', display_name: null, riot_name: null, puuids: [], riot_ids: [] },
      ],
      profiles: [],
      riot_accounts: [],
    }
    vi.resetModules()
    graph = await import('./graph')
    ;({ comparePlayers } = await import('./compute'))
  })

  it('matches loadMatchGraph for player H2H without scanning unrelated matches or identity index', async () => {
    const scoped = await graph.loadPlayerGraph(['p1', 'p2'])
    expect(scoped.matches.map((m) => m.id).sort()).toEqual(['m1', 'm2', 'm3'])
    expect(http.requests.map(tableOf)).not.toContain('profiles')
    expect(http.requests.map(tableOf)).not.toContain('riot_accounts')

    const full = await graph.loadMatchGraph()
    expect(comparePlayers(['p1', 'p2'], scoped)).toEqual(comparePlayers(['p1', 'p2'], full))
  })
})
