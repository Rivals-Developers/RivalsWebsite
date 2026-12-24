import { describe, expect, it, vi } from 'vitest'

vi.mock('#lib/supabase/admin.ts', () => ({ supabaseAdmin: {} }))

import { leagueWeek, rankWeeklyPerformers, type WeeklyStatRow } from './weekly-performers'

function row(over: Partial<WeeklyStatRow>): WeeklyStatRow {
  return {
    match_id: 'm1',
    match_map_id: 'mm1',
    profile_id: null,
    team_id: 't1',
    player_name: null,
    puuid: null,
    rounds: 24,
    acs: 200,
    adr: 130,
    kast_pct: 70,
    kills: 18,
    deaths: 15,
    assists: 4,
    fk: 2,
    ...over,
  }
}

describe('leagueWeek', () => {
  // Central time: CST is UTC−6 in January.
  const monday = Date.parse('2027-01-04T06:00:00Z') // Mon Jan 4, 00:00 CST
  const nextMonday = Date.parse('2027-01-11T06:00:00Z')

  it('runs Monday midnight to Monday midnight on league time', () => {
    expect(leagueWeek(new Date('2027-01-07T20:00:00Z'))).toEqual({ from: monday, to: nextMonday })
  })

  it('keeps Sunday night in the week that is ending', () => {
    // Sun Jan 10, 11:30 PM CST
    expect(leagueWeek(new Date('2027-01-11T05:30:00Z'))).toEqual({ from: monday, to: nextMonday })
  })

  it('starts a new week at Monday midnight', () => {
    expect(leagueWeek(new Date(nextMonday)).from).toBe(nextMonday)
  })

  it('handles the daylight saving change', () => {
    // Mon Mar 15, 2027 00:00 CDT is 05:00 UTC; the week before began in CST.
    const week = leagueWeek(new Date('2027-03-16T12:00:00Z'))
    expect(week.from).toBe(Date.parse('2027-03-15T05:00:00Z'))
    expect(week.to).toBe(Date.parse('2027-03-22T05:00:00Z'))
    const before = leagueWeek(new Date('2027-03-14T12:00:00Z'))
    expect(before).toEqual({
      from: Date.parse('2027-03-08T06:00:00Z'),
      to: Date.parse('2027-03-15T05:00:00Z'),
    })
  })
})

describe('rankWeeklyPerformers', () => {
  it('ranks single maps by ACS, keeping each player’s best map', () => {
    const ranked = rankWeeklyPerformers([
      row({ match_map_id: 'm1', profile_id: 'a', acs: 250 }),
      row({ match_map_id: 'm2', profile_id: 'a', acs: 320 }),
      row({ match_map_id: 'm1', profile_id: 'b', acs: 280 }),
    ])
    expect(ranked.map((r) => [r.playerKey, r.row.match_map_id])).toEqual([
      ['a', 'm2'],
      ['b', 'm1'],
    ])
  })

  it('counts one big map from a player who played only one', () => {
    const ranked = rankWeeklyPerformers([
      row({ profile_id: 'regular', acs: 200, rounds: 24 }),
      row({ profile_id: 'sub', acs: 400, rounds: 20 }),
    ])
    expect(ranked[0].playerKey).toBe('sub')
  })

  it('leaves out maps cut short', () => {
    const ranked = rankWeeklyPerformers([row({ profile_id: 'a', acs: 500, rounds: 4 })])
    expect(ranked).toEqual([])
  })

  it('keys unlinked players by PUUID, then name', () => {
    const ranked = rankWeeklyPerformers([
      row({ puuid: 'p1', player_name: 'Old#NA1' }),
      row({ puuid: 'p1', player_name: 'New#NA1' }),
      row({ player_name: 'Solo#EU' }),
    ])
    expect(ranked.map((r) => r.playerKey).sort()).toEqual(['name:solo#eu', 'puuid:p1'])
  })

  it('keeps the top five', () => {
    const rows = Array.from({ length: 7 }, (_, i) => row({ profile_id: `p${i}`, acs: 100 + i }))
    const ranked = rankWeeklyPerformers(rows)
    expect(ranked).toHaveLength(5)
    expect(ranked[0].playerKey).toBe('p6')
  })
})
