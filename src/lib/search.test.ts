import { describe, expect, it } from 'vitest'
import { normalizeSearch, searchIndex, searchSeasons, type SearchIndex } from './search'

const index: SearchIndex = {
  players: [
    {
      id: 'p1',
      name: 'Aceman',
      riotIds: ['ace', 'ace#NA1'],
      avatarUrl: null,
      team: null,
      teamSeason: null,
    },
    {
      id: 'p2',
      name: 'Big Moxie',
      riotIds: ['zzz#000'],
      avatarUrl: null,
      team: null,
      teamSeason: null,
    },
    {
      id: 'p3',
      name: 'Grace',
      riotIds: ['acer#111'],
      avatarUrl: null,
      team: null,
      teamSeason: null,
    },
  ],
  teams: [
    {
      id: 't2',
      name: 'Ace Squad',
      tag: 'ACE',
      logoUrl: null,
      season: 'S5',
      seasonStartsOn: '2026-09-01',
      external: false,
    },
    {
      id: 't1',
      name: 'Ace Squad',
      tag: 'ACE',
      logoUrl: null,
      season: 'S4',
      seasonStartsOn: '2026-05-01',
      external: false,
    },
    {
      id: 't3',
      name: 'Ace Shitters',
      tag: null,
      logoUrl: null,
      season: 'SL',
      seasonStartsOn: '2026-06-01',
      external: true,
    },
  ],
}

describe('normalizeSearch', () => {
  it('lowercases, strips accents and punctuation but keeps #', () => {
    expect(normalizeSearch('  Café_Boy#NA1 ')).toBe('cafe boy#na1')
  })
})

describe('searchIndex', () => {
  it('returns nothing for an empty query', () => {
    expect(searchIndex(index, '   ')).toEqual({ players: [], teams: [], season: null })
  })

  it('ranks prefix matches above word and substring matches', () => {
    const ids = searchIndex(index, 'ace').players.map((p) => p.id)
    // Aceman: name prefix; Grace: riot ID prefix "acer" (below name bonus) and name substring.
    expect(ids).toEqual(['p1', 'p3'])
  })

  it('finds a player by a Riot ID with its tag', () => {
    expect(searchIndex(index, 'zzz#000').players.map((p) => p.id)).toEqual(['p2'])
  })

  it('matches the start of a later word', () => {
    expect(searchIndex(index, 'mox').players.map((p) => p.id)).toEqual(['p2'])
  })

  it('keeps every season of a recurring team, newest first, and hides external events', () => {
    expect(searchIndex(index, 'ace').teams.map((t) => t.id)).toEqual(['t2', 't1'])
    expect(searchIndex(index, 'ace', { includeExternal: true }).teams.map((t) => t.id)).toEqual([
      't2',
      't1',
      't3',
    ])
  })
})

describe('season filter', () => {
  const team = (id: string, name: string, season: string, external = false) => ({
    id,
    name,
    tag: null,
    logoUrl: null,
    season,
    seasonStartsOn: null,
    external,
  })
  const seasons: SearchIndex = {
    players: index.players,
    teams: [
      team('ten', 'Tenners', 'Rivals Season 10'),
      ...Array.from({ length: 8 }, (_, i) =>
        team(`four${8 - i}`, `Team ${8 - i}`, 'Rivals Season 4')
      ),
      team('one', 'Oners', 'Rivals Season 1'),
      team('ext', 'Outsiders', 'Other Cup Season 4', true),
    ],
  }
  const ids = (query: string) => searchIndex(seasons, query).teams.map((t) => t.id)
  const all = Array.from({ length: 8 }, (_, i) => `four${i + 1}`)

  it.each(['season 4', 'Season4', 's4', 'Rivals Season 4', 'season 4 teams'])(
    'lists every team of the season for "%s", past the limit and by name',
    (query) => {
      expect(ids(query)).toEqual(all)
      expect(searchIndex(seasons, query).season).toBe('Rivals Season 4')
    }
  )

  it('leaves external events out even when they are shown', () => {
    const { teams } = searchIndex(seasons, 'season 4', { includeExternal: true })
    expect(teams.map((t) => t.id)).toEqual(all)
  })

  it('does not confuse season 1 with season 10', () => {
    expect(ids('season 1')).toEqual(['one'])
    expect(ids('season 10')).toEqual(['ten'])
  })

  it('narrows the season by the rest of the query, on either side', () => {
    expect(ids('season 4 team 3')).toEqual(['four3'])
    expect(ids('team 3 s4')).toEqual(['four3'])
    expect(ids('season 4 oners')).toEqual([])
  })

  describe('picked filters', () => {
    const player = (id: string, name: string, history: { team: string; season: string }[]) => ({
      id,
      name,
      riotIds: [],
      avatarUrl: null,
      team: 'Latest',
      teamSeason: 'Rivals Season 10',
      history,
    })
    const picked: SearchIndex = {
      teams: seasons.teams,
      players: [
        player('a', 'Teague', [
          { team: 'Team 1', season: 'Rivals Season 4' },
          { team: 'Tenners', season: 'Rivals Season 10' },
        ]),
        player('b', 'Teal', [{ team: 'Tenners', season: 'Rivals Season 10' }]),
      ],
    }
    const season = 'Rivals Season 4'

    it('lists a picked season with nothing typed: teams, or players when asked', () => {
      const every = searchIndex(picked, '', { season })
      expect(every.teams.map((t) => t.id)).toEqual(all)
      expect(every.players).toEqual([])

      const players = searchIndex(picked, '', { season, kind: 'players' })
      expect(players.teams).toEqual([])
      expect(players.players.map((p) => [p.id, p.team])).toEqual([['a', 'Team 1']])
    })

    it('searches one kind only, within the season when one is picked', () => {
      expect(searchIndex(picked, 'tea', { kind: 'players' }).teams).toEqual([])
      expect(searchIndex(picked, 'tea', { kind: 'teams' }).players).toEqual([])
      const both = searchIndex(picked, 'tea', { season })
      expect(both.players.map((p) => p.id)).toEqual(['a'])
      expect(both.teams.map((t) => t.id)).toEqual(all)
    })

    it('copes with a cached index that has no player history', () => {
      expect(searchIndex(index, 'ace', { season }).players).toEqual([])
    })

    it('offers each season once, external events only when shown', () => {
      expect(searchSeasons(picked)).toEqual([
        'Rivals Season 10',
        'Rivals Season 4',
        'Rivals Season 1',
      ])
      expect(searchSeasons(picked, true)).toContain('Other Cup Season 4')
    })
  })

  it('searches normally when no such season has teams', () => {
    expect(searchIndex(seasons, 'season 99')).toEqual({ players: [], teams: [], season: null })
  })
})
