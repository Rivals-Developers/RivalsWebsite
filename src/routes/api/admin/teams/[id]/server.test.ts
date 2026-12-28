import { beforeEach, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  existing: {} as Record<string, unknown>,
  update: vi.fn(),
}))

vi.mock('#lib/supabase/admin.ts', () => ({
  supabaseAdmin: {
    from: () => ({
      select: () => ({
        eq: () => ({ maybeSingle: async () => ({ data: h.existing, error: null }) }),
      }),
      update: (values: Record<string, unknown>) => {
        h.update(values)
        const single = async () => ({ data: { ...h.existing, ...values }, error: null })
        return { eq: () => ({ select: () => ({ single }) }) }
      },
    }),
  },
}))
vi.mock('#lib/server/auth/profile.ts', () => ({ requireAdmin: async () => ({ id: 'admin-1' }) }))
vi.mock('#lib/server/audit/admin-actions.ts', () => ({ logAdminAction: vi.fn() }))
vi.mock('#lib/server/logo-upload.ts', () => ({ uploadLogo: vi.fn() }))
vi.mock('#lib/server/seasons/finalPlacementsCache.ts', () => ({
  invalidateFinalPlacements: vi.fn(),
}))
vi.mock('#lib/server/discord/announce.ts', () => ({ inBackground: vi.fn(), postTeamLogo: vi.fn() }))

import { PATCH } from './+server'

const ROLE = '123456789012345678'

function save(fields: Record<string, string>) {
  const body = new FormData()
  for (const [key, value] of Object.entries({ name: 'Ember', tag: 'EMB', ...fields }))
    body.append(key, value)
  const request = new Request('http://localhost/api/admin/teams/t1', { method: 'PATCH', body })
  return PATCH({ locals: {}, params: { id: 't1' }, request } as unknown as Parameters<
    typeof PATCH
  >[0])
}

beforeEach(() => {
  h.update.mockClear()
  h.existing = { id: 't1', status: 'active', logo_path: 'logo.png', discord_role_id: ROLE }
})

it.each([
  ['saves a role ID', { discordRoleId: ' 987654321098765432 ' }, '987654321098765432'],
  ['clears it when empty', { discordRoleId: '' }, null],
  ['leaves it alone when the form does not send it', {}, ROLE],
])('%s', async (_what, fields, saved) => {
  await save(fields as Record<string, string>)
  expect(h.update).toHaveBeenCalledWith(expect.objectContaining({ discord_role_id: saved }))
})

it('refuses anything that is not a role ID', async () => {
  await expect(save({ discordRoleId: '@Ember' })).rejects.toMatchObject({ status: 400 })
  expect(h.update).not.toHaveBeenCalled()
})
