import { beforeEach, expect, it, vi } from 'vitest'

const { order, loadQueuedTeams } = vi.hoisted(() => ({ order: vi.fn(), loadQueuedTeams: vi.fn() }))
vi.mock('#lib/supabase/admin.ts', () => ({
  supabaseAdmin: { from: () => ({ select: () => ({ eq: () => ({ order }) }) }) },
}))
vi.mock('#lib/server/teams/queued.ts', () => ({ loadQueuedTeams }))

import { loadSeasonTeams } from './season-teams.ts'

const row = (id: string, status = 'active', approval_status = 'approved') => ({
  id,
  name: id,
  tag: null,
  status,
  approval_status,
})
const ids = async (viewing: string) => (await loadSeasonTeams('s1', viewing)).map((t) => t.id)

beforeEach(() => {
  vi.clearAllMocks()
  loadQueuedTeams.mockResolvedValue(new Map([['queued', 's1']]))
  order.mockResolvedValue({
    data: [
      row('alpha', 'disbanded'),
      row('bravo'),
      row('pending', 'active', 'pending'),
      row('queued'),
    ],
    error: null,
  })
})

it('lists the public teams, disbanded ones last', async () => {
  expect(await ids('bravo')).toEqual(['bravo', 'alpha'])
})

it('keeps the team being viewed even when it is not public', async () => {
  expect(await ids('pending')).toEqual(['bravo', 'pending', 'alpha'])
  expect(await ids('queued')).toEqual(['bravo', 'queued', 'alpha'])
})

it('is empty for a team without a season or when the read fails', async () => {
  expect(await loadSeasonTeams(null, 'bravo')).toEqual([])
  vi.spyOn(console, 'error').mockImplementation(() => {})
  order.mockResolvedValue({ data: null, error: { message: 'down' } })
  expect(await ids('bravo')).toEqual([])
})
