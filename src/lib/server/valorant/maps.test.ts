import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseVetoLine, resolveVetoActions } from './maps'

describe('parseVetoLine', () => {
  it('reads the team and starting side from a normalized pick line', () => {
    expect(parseVetoLine('NVG picks Haven · VP starts Defender', new Map())).toMatchObject({
      team: 'NVG',
      side: { team: 'VP', side: 'Defender' },
    })
  })
  it('reads a decider line, which has no acting team', () => {
    expect(parseVetoLine('Breeze decider · VP starts Attacker', new Map())).toMatchObject({
      team: null,
      side: { team: 'VP', side: 'Attacker' },
    })
  })
  it('reads a plain ban and leaves free-form lines alone', () => {
    expect(parseVetoLine('Monster Z bans Sunset', new Map())).toMatchObject({
      team: 'Monster Z',
      side: null,
    })
    expect(parseVetoLine('Ban: Team A - Haven', new Map())).toMatchObject({
      team: null,
      side: null,
    })
  })
})

it('resolves the played map from the action even when a team name contains a map name', () => {
  const lookup = new Map([
    [
      'lotus',
      {
        displayName: 'Lotus',
        splash: '',
        listViewIcon: 'lotus.png',
        minimap: null,
        competitive: true,
      },
    ],
    [
      'breeze',
      {
        displayName: 'Breeze',
        splash: '',
        listViewIcon: 'breeze.png',
        minimap: null,
        competitive: true,
      },
    ],
  ])
  const common = { map: 'Lotus', byAdmin: false, auto: false }
  expect(
    resolveVetoActions(
      [
        { ...common, order: 0, kind: 'pick', teamId: 'a', side: null },
        { ...common, order: 1, kind: 'side', teamId: 'b', side: 'Defender' },
      ],
      (id) => (id === 'a' ? 'Breeze Esports' : 'Bravo'),
      lookup
    )
  ).toEqual([
    {
      text: 'Breeze Esports picks Lotus · Bravo starts Defender',
      mapName: 'Lotus',
      image: 'lotus.png',
      action: 'pick',
      team: 'Breeze Esports',
      side: { team: 'Bravo', side: 'Defender' },
      label: null,
    },
  ])
})

describe('getValorantMapLookup caching', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.resetModules()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('backs off after an upstream failure instead of stalling every request', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 503 }))
    vi.stubGlobal('fetch', fetchMock)

    const { getValorantMapLookup } = await import('./maps')

    const first = await getValorantMapLookup()
    expect(first.size).toBe(0)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // Subsequent calls inside the 5-minute backoff return immediately without fetching.
    const second = await getValorantMapLookup()
    expect(second.size).toBe(0)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // After the backoff window elapses, it retries and caches a good response.
    fetchMock.mockResolvedValueOnce(
      Response.json({
        data: [
          {
            displayName: 'Ascent',
            splash: 'ascent-splash.png',
            listViewIcon: 'ascent-list.png',
            tacticalDescription: 'A/B Sites',
          },
        ],
      })
    )
    vi.advanceTimersByTime(5 * 60 * 1000 + 1)

    const third = await getValorantMapLookup()
    expect(third.get('ascent')?.displayName).toBe('Ascent')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})
