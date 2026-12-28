import { beforeEach, expect, it, vi } from 'vitest'

const { leagueTeamsOf, loadTeamsById } = vi.hoisted(() => ({
  leagueTeamsOf: vi.fn(),
  loadTeamsById: vi.fn(),
}))
vi.mock('#lib/server/scrims/sides.ts', () => ({ leagueTeamsOf }))
vi.mock('#lib/server/teams/lookup.ts', () => ({ loadTeamsById }))

import { getViewerTeam } from './viewer-team.ts'

const team = { id: 't1', name: 'Alpha', tag: 'ALP', logo_url: null }

beforeEach(() => {
  vi.clearAllMocks()
  loadTeamsById.mockResolvedValue(new Map([['t1', team]]))
})

it('returns the current team, read once', async () => {
  leagueTeamsOf.mockResolvedValue(new Map([['on-team', 't1']]))
  expect(await getViewerTeam('on-team')).toEqual(team)
  expect(await getViewerTeam('on-team')).toEqual(team)
  expect(leagueTeamsOf).toHaveBeenCalledTimes(1)
})

it('is null for a player on no team', async () => {
  leagueTeamsOf.mockResolvedValue(new Map())
  expect(await getViewerTeam('teamless')).toBeNull()
  expect(loadTeamsById).not.toHaveBeenCalled()
})

it('leaves the link out when the read fails, then retries', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  leagueTeamsOf.mockRejectedValueOnce(new Error('down'))
  expect(await getViewerTeam('retry')).toBeNull()
  leagueTeamsOf.mockResolvedValue(new Map([['retry', 't1']]))
  expect(await getViewerTeam('retry')).toEqual(team)
})
