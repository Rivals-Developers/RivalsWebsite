import { expect, it, vi } from 'vitest'

import { createAdminDashboardState } from './state'

const emptyData = { users: null, seasons: [], approved: [], seasonTeams: [], matches: [] }

function setup(fetchDashboardData: () => Promise<typeof emptyData>) {
  const state = createAdminDashboardState({
    fetchAdapter: { json: vi.fn(), form: vi.fn(), fetchDashboardData },
  })
  const sink = { setLoading: vi.fn(), setError: vi.fn(), setSuccess: vi.fn(), replaceData: vi.fn() }
  return { state, sink }
}

it('keeps the message of the save it follows', async () => {
  const { state, sink } = setup(async () => emptyData)
  await state.refresh(sink)

  expect(sink.replaceData).toHaveBeenCalledWith(emptyData)
  expect(sink.setSuccess).not.toHaveBeenCalled()
  expect(sink.setError).not.toHaveBeenCalled()
})

it('reports a failed refresh', async () => {
  const { state, sink } = setup(async () => {
    throw new Error('Failed to fetch matches')
  })
  await state.refresh(sink)

  expect(sink.setError).toHaveBeenCalledWith('Failed to fetch matches')
  expect(sink.setLoading).toHaveBeenLastCalledWith(false)
})
