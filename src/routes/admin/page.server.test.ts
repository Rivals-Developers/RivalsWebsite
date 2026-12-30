import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  listAdminUsers: vi.fn(),
  getAdminPendingCounts: vi.fn(),
  listAdminSeasons: vi.fn(),
  listAdminTeams: vi.fn(),
  listAdminMatches: vi.fn(),
  listSeasonTeams: vi.fn(),
  loadPickemTab: vi.fn(),
  loadSeasonTabOptions: vi.fn(),
  getAdminTabCounts: vi.fn(),
}))
vi.mock('#lib/server/auth/profile.ts', () => ({ requireAdmin: h.requireAdmin }))
vi.mock('#lib/server/admin/users.ts', () => ({ listAdminUsers: h.listAdminUsers }))
vi.mock('#lib/server/admin/pending-counts.ts', () => ({
  getAdminPendingCounts: h.getAdminPendingCounts,
}))
vi.mock('#lib/server/admin/dashboard.ts', () => h)

import { load } from './+page.server'

type LoadResult = Exclude<Awaited<ReturnType<typeof load>>, void>

function run(query = '', cookies: Record<string, string> = {}) {
  return load({
    locals: { user: { sub: 'admin' } },
    url: new URL(`http://localhost/admin${query}`),
    cookies: { get: (name: string) => cookies[name] },
  } as unknown as Parameters<typeof load>[0]) as Promise<LoadResult>
}

beforeEach(() => {
  vi.resetAllMocks()
  h.listAdminSeasons.mockResolvedValue([
    { id: 's5', is_active: true },
    { id: 's4', is_active: false },
  ])
  h.listAdminTeams.mockResolvedValue([
    { id: 't1', approval_status: 'approved' },
    { id: 't2', approval_status: 'pending' },
  ])
  h.listAdminMatches.mockResolvedValue([{ id: 'm1' }])
  h.listSeasonTeams.mockResolvedValue([])
  h.listAdminUsers.mockResolvedValue([{ id: 'u1' }])
  h.loadPickemTab.mockResolvedValue({
    pickems: [],
    standings: {},
    swissSeeds: {},
    seasonMatches: [],
  })
  h.getAdminTabCounts.mockResolvedValue({ users: 9, pickems: 1 })
  h.getAdminPendingCounts.mockResolvedValue({ moderation: 0, signups: 0 })
})

describe('admin dashboard load', () => {
  it('refuses a non-admin', async () => {
    h.requireAdmin.mockRejectedValue(new Error('forbidden'))
    await expect(run()).rejects.toThrow('forbidden')
    expect(h.listAdminTeams).not.toHaveBeenCalled()
  })

  it('leaves out rows the opening tab does not use', async () => {
    const data = await run()
    expect(data).toMatchObject({ tab: 'matches', seasonId: 's5', users: null, pickemTab: null })
    expect(data.approvedTeams.map((team: { id: string }) => team.id)).toEqual(['t1'])
    expect(h.listAdminUsers).not.toHaveBeenCalled()
    expect(h.loadPickemTab).not.toHaveBeenCalled()
  })

  it('renders the remembered tab and season', async () => {
    const data = await run('', { admin_tab: 'users', admin_season: 's4' })
    expect(data).toMatchObject({ tab: 'users', seasonId: 's4', users: [{ id: 'u1' }] })
    expect(h.listAdminMatches).toHaveBeenCalledWith('s4')
  })

  it('never waits for the outside map services', async () => {
    await run('?tab=seasons')
    expect(h.loadSeasonTabOptions).not.toHaveBeenCalled()
  })

  it('starts every list without waiting for another to finish', async () => {
    let finish = (_rows: unknown[]) => {}
    h.listAdminTeams.mockReturnValue(new Promise((resolve) => (finish = resolve)))
    const pending = run('?tab=pickems')
    await vi.waitFor(() => expect(h.listAdminTeams).toHaveBeenCalled())
    for (const list of [
      h.listSeasonTeams,
      h.listAdminMatches,
      h.loadPickemTab,
      h.getAdminTabCounts,
    ])
      expect(list).toHaveBeenCalled()
    finish([])
    await pending
  })

  it('still opens when one list fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    h.listAdminMatches.mockRejectedValue(new Error('down'))
    expect(await run()).toMatchObject({ matches: [], approvedTeams: [{ id: 't1' }] })
  })
})
