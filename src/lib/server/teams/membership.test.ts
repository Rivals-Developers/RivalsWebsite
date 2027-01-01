import { beforeEach, expect, it, vi } from 'vitest'

vi.mock('#lib/supabase/admin.ts', async () => ({
  supabaseAdmin: (await import('#lib/server/players/fake-supabase.ts')).supabaseAdmin,
}))

import { resetFakeDb } from '#lib/server/players/fake-supabase.ts'
import { resolveRosterIdentity } from '#lib/server/teams/membership.ts'

beforeEach(() =>
  resetFakeDb({
    profiles: [
      { id: 'owner', display_name: 'Alice' },
      { id: 'impostor', display_name: 'Penguin' },
    ],
    riot_accounts: [
      {
        id: 'acc',
        profile_id: 'owner',
        riot_name: 'Rize',
        riot_tag: 'NA1',
        puuid: 'p-rize',
        is_primary: true,
        status: 'approved',
      },
    ],
  })
)

it('resolves a typed roster name by Riot account, not by display name', async () => {
  expect(await resolveRosterIdentity('rize')).toMatchObject({ profileId: 'owner', puuid: 'p-rize' })
  expect(await resolveRosterIdentity('Penguin')).toMatchObject({ profileId: null, puuid: null })
})
