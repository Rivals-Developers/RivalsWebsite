import { beforeEach, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  setRoleSyncEnabled: vi.fn(),
  approveRemovals: vi.fn(),
}))
vi.mock('#lib/server/auth/profile.ts', () => ({ requireAdmin: h.requireAdmin }))
vi.mock('#lib/server/audit/admin-actions.ts', () => ({ logAdminAction: vi.fn() }))
vi.mock('#lib/server/discord-roles/sync.ts', () => h)

import { POST } from './+server'

const post = (body: unknown) =>
  POST({
    locals: {},
    request: new Request('http://localhost', { method: 'POST', body: JSON.stringify(body) }),
  } as unknown as Parameters<typeof POST>[0])

beforeEach(() => {
  vi.clearAllMocks()
  h.requireAdmin.mockResolvedValue({ id: 'admin-1' })
  h.approveRemovals.mockResolvedValue(1)
})

it('turns the sync on and off', async () => {
  await post({ action: 'enable' })
  await post({ action: 'disable' })
  expect(h.setRoleSyncEnabled.mock.calls).toEqual([
    [true, 'admin-1'],
    [false, 'admin-1'],
  ])
})

it('refuses anyone but an admin', async () => {
  h.requireAdmin.mockRejectedValue({ status: 403 })
  await expect(post({ action: 'enable' })).rejects.toMatchObject({ status: 403 })
  expect(h.setRoleSyncEnabled).not.toHaveBeenCalled()
})

it.each([null, { action: 'wipe' }, { action: 'approve-removals', removals: [{ roleId: 1 }] }])(
  'refuses %j',
  async (body) => {
    await expect(post(body)).rejects.toMatchObject({ status: 400 })
    expect(h.approveRemovals).not.toHaveBeenCalled()
  }
)
