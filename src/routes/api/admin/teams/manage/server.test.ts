import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { RequestHandler } from '@sveltejs/kit'

// Hand-written Supabase fake: reads come from `state.reads` (per table), every
// insert/update/upsert/delete is recorded in `state.writes` instead of run.
const h = vi.hoisted(() => {
  type Result = { data: unknown; error: { code?: string; message?: string } | null }
  type Write = {
    table: string
    op: 'insert' | 'update' | 'upsert' | 'delete'
    values: Record<string, unknown> | undefined
    filters: Array<[string, unknown[]]>
  }
  const state = {
    reads: {} as Record<string, Result>,
    writeResults: {} as Record<string, Result>,
    writes: [] as Write[],
    removed: [] as string[],
  }
  const ok = (data: unknown = null): Result => ({ data, error: null })

  function query(table: string) {
    let write: { op: Write['op']; values: Record<string, unknown> | undefined } | null = null
    const filters: Array<[string, unknown[]]> = []
    const settle = (): Result => {
      if (!write) return state.reads[table] ?? ok()
      state.writes.push({ table, op: write.op, values: write.values, filters: [...filters] })
      return state.writeResults[table] ?? ok({ id: 'row-1', ...(write.values ?? {}) })
    }
    const api = {
      select: () => api,
      order: () => api,
      limit: () => api,
      eq: (...args: unknown[]) => (filters.push(['eq', args]), api),
      neq: (...args: unknown[]) => (filters.push(['neq', args]), api),
      is: (...args: unknown[]) => (filters.push(['is', args]), api),
      in: (...args: unknown[]) => (filters.push(['in', args]), api),
      ilike: (...args: unknown[]) => (filters.push(['ilike', args]), api),
      insert: (values: Record<string, unknown>) => ((write = { op: 'insert', values }), api),
      update: (values: Record<string, unknown>) => ((write = { op: 'update', values }), api),
      upsert: (values: Record<string, unknown>) => ((write = { op: 'upsert', values }), api),
      delete: () => ((write = { op: 'delete', values: undefined }), api),
      single: () => Promise.resolve(settle()),
      maybeSingle: () => Promise.resolve(settle()),
      then: (resolve: (r: Result) => unknown, reject: (e: unknown) => unknown) =>
        Promise.resolve(settle()).then(resolve, reject),
    }
    return api
  }

  return {
    state,
    ok,
    logAdminAction: vi.fn(),
    createNotification: vi.fn(),
    resolveRosterIdentity: vi.fn(),
    resolveRosterIdentityByPuuid: vi.fn(),
    invalidateFinalPlacements: vi.fn(),
    supabase: { from: query, storage: { from: () => ({}) } },
  }
})

vi.mock('#lib/supabase/admin.ts', () => ({ supabaseAdmin: h.supabase }))
vi.mock('#lib/server/audit/admin-actions.ts', () => ({ logAdminAction: h.logAdminAction }))
vi.mock('#lib/server/notifications/index.ts', () => ({ createNotification: h.createNotification }))
vi.mock('#lib/server/teams/membership.ts', () => ({
  resolveRosterIdentity: h.resolveRosterIdentity,
  resolveRosterIdentityByPuuid: h.resolveRosterIdentityByPuuid,
}))
vi.mock('#lib/server/seasons/finalPlacementsCache.ts', () => ({
  invalidateFinalPlacements: h.invalidateFinalPlacements,
}))

import { DELETE, PATCH, POST, PUT } from './+server'

const ADMIN_PROFILE = { id: 'admin-1', role: 'admin' }
const ADMIN_USER = { sub: 'auth0|admin' }
const PLAYER_USER = { sub: 'auth0|player' }
const PLAYER_PROFILE = { id: 'player-1', role: 'player' }

const ACTIVE_TEAM = {
  id: 't-1',
  name: 'Ember',
  approval_status: 'approved',
  season_id: 's-1',
  seasons: { is_active: true },
}

type Event = Parameters<RequestHandler>[0]

function event(body: unknown, user: { sub: string } | null): Event {
  const request = new Request('http://localhost/api/admin/teams/manage', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return { locals: { user }, request, params: {}, url: new URL(request.url) } as unknown as Event
}

/** Status of a handler call, whether it throws an HttpError or returns a Response. */
async function statusOf(run: () => Response | Promise<Response>): Promise<number> {
  try {
    return (await run()).status
  } catch (err) {
    const status = (err as { status?: unknown }).status
    if (typeof status === 'number') return status
    throw err
  }
}

function writesTo(table: string) {
  return h.state.writes.filter((w) => w.table === table)
}

beforeEach(() => {
  vi.clearAllMocks()
  h.state.reads = {
    profiles: h.ok(ADMIN_PROFILE),
    teams: h.ok(ACTIVE_TEAM),
    team_memberships: h.ok(null),
  }
  h.state.writeResults = {}
  h.state.writes = []
  h.state.removed = []
  h.resolveRosterIdentity.mockResolvedValue({
    profileId: null,
    puuid: null,
    playerName: 'Penguinz',
  })
  h.resolveRosterIdentityByPuuid.mockResolvedValue({
    profileId: null,
    puuid: 'puu-1',
    playerName: 'Penguin',
  })
})

describe('admin team roster API: refuses non-admin callers and writes nothing', () => {
  const endpoints: Array<[string, RequestHandler, unknown]> = [
    ['POST', POST, { teamId: 't-1', playerName: 'Penguinz', role: 'player' }],
    ['DELETE', DELETE, { teamId: 't-1' }],
    ['PATCH', PATCH, { teamId: 't-1', profileId: 'player-2' }],
    ['PUT', PUT, { membershipId: 7, riotId: 'Penguin#1234' }],
  ]
  const callers: Array<[string, { sub: string } | null, () => void, number]> = [
    ['anonymous', null, () => {}, 401],
    ['a player', PLAYER_USER, () => (h.state.reads.profiles = h.ok(PLAYER_PROFILE)), 403],
    ['an account with no profile', ADMIN_USER, () => (h.state.reads.profiles = h.ok(null)), 403],
  ]

  for (const [method, handler, body] of endpoints) {
    for (const [who, user, setup, status] of callers) {
      it(`${method} refuses ${who} with ${status}`, async () => {
        setup()
        const code = await statusOf(() => handler(event(body, user)))

        expect(code).toBe(status)
        expect(h.state.writes).toEqual([])
        expect(h.logAdminAction).not.toHaveBeenCalled()
        expect(h.createNotification).not.toHaveBeenCalled()
      })
    }
  }
})

describe('admin team roster API: POST adds a player', () => {
  it('rejects a body with no team id before resolving or inserting', async () => {
    const status = await statusOf(() => POST(event({ profileId: 'player-2' }, ADMIN_USER)))

    expect(status).toBe(400)
    expect(h.state.writes).toEqual([])
  })

  it('rejects an unknown membership role', async () => {
    const status = await statusOf(() =>
      POST(event({ teamId: 't-1', profileId: 'player-2', role: 'wizard' }, ADMIN_USER))
    )

    expect(status).toBe(400)
    expect(h.state.writes).toEqual([])
  })

  it('refuses a team that is not approved yet', async () => {
    h.state.reads.teams = h.ok({ ...ACTIVE_TEAM, approval_status: 'pending' })

    const status = await statusOf(() =>
      POST(event({ teamId: 't-1', profileId: 'player-2' }, ADMIN_USER))
    )

    expect(status).toBe(400)
    expect(h.state.writes).toEqual([])
  })

  it('rejects a team with no player identity at all before inserting', async () => {
    const status = await statusOf(() => POST(event({ teamId: 't-1' }, ADMIN_USER)))

    expect(status).toBe(400)
    expect(h.state.writes).toEqual([])
  })

  it('returns 409 when the player is already on this team and writes nothing', async () => {
    h.state.reads.team_memberships = h.ok({ id: 9, team_id: 't-1', teams: { name: 'Ember' } })

    await expect(
      POST(event({ teamId: 't-1', profileId: 'player-2' }, ADMIN_USER))
    ).rejects.toMatchObject({ status: 409, body: { message: 'Player is already on this team' } })
    expect(h.state.writes).toEqual([])
  })

  it('asks for a transfer instead of writing when the player is on another team', async () => {
    h.state.reads.team_memberships = h.ok({ id: 9, team_id: 't-9', teams: { name: 'Blaze' } })

    const res = await POST(event({ teamId: 't-1', profileId: 'player-2' }, ADMIN_USER))

    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({
      message: 'Player is already on "Blaze" this season',
      transferable: true,
      fromTeam: '"Blaze"',
    })
    expect(h.state.writes).toEqual([])
  })

  it('on transfer, closes the old membership and inserts the new one', async () => {
    h.state.reads.team_memberships = h.ok({ id: 9, team_id: 't-9', teams: { name: 'Blaze' } })

    const res = await POST(
      event({ teamId: 't-1', profileId: 'player-2', role: 'captain', transfer: true }, ADMIN_USER)
    )

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ success: true, transferred: true })
    const [close] = writesTo('team_memberships').filter((w) => w.op === 'update')
    expect(close.values).toMatchObject({ is_active: false })
    expect(close.values).toHaveProperty('left_at')
    expect(close.filters).toContainEqual(['in', ['id', [9]]])
    const [insert] = writesTo('team_memberships').filter((w) => w.op === 'insert')
    expect(insert.values).toMatchObject({
      team_id: 't-1',
      profile_id: 'player-2',
      role: 'captain',
      is_active: true,
    })
    expect(h.logAdminAction).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: 'team_player_transferred' })
    )
  })

  it('adds a plain roster row and pings the player only when the season is live', async () => {
    await POST(event({ teamId: 't-1', profileId: 'player-2', role: 'coach' }, ADMIN_USER))

    const [insert] = writesTo('team_memberships')
    expect(insert.values).toMatchObject({
      team_id: 't-1',
      profile_id: 'player-2',
      role: 'coach',
      is_active: true,
    })
    expect(h.logAdminAction).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: 'team_player_added' })
    )
    expect(h.createNotification).toHaveBeenCalledWith(
      expect.objectContaining({ recipientProfileId: 'player-2', type: 'team_roster_added' })
    )
  })

  it('stores a sub who also coaches as one spot with both roles', async () => {
    const body = { teamId: 't-1', profileId: 'player-2', roles: ['coach', 'substitute'] }
    await POST(event(body, ADMIN_USER))

    const inserts = writesTo('team_memberships')
    expect(inserts).toHaveLength(1)
    expect(inserts[0].values).toMatchObject({
      role: 'substitute',
      metadata: { extra_roles: ['coach'] },
    })
    expect(h.createNotification).toHaveBeenCalledWith(
      expect.objectContaining({ body: 'Roster roles: Sub / Coach' })
    )
  })

  it.each([[['player', 'substitute']], [['coach', 'wizard']], [[]]])(
    'refuses roles %j and writes nothing',
    async (roles) => {
      const status = await statusOf(() =>
        POST(event({ teamId: 't-1', profileId: 'player-2', roles }, ADMIN_USER))
      )

      expect(status).toBe(400)
      expect(h.state.writes).toEqual([])
    }
  )

  it('does not notify anyone when backfilling a past season', async () => {
    h.state.reads.teams = h.ok({ ...ACTIVE_TEAM, seasons: { is_active: false } })

    await POST(event({ teamId: 't-1', profileId: 'player-2' }, ADMIN_USER))

    expect(writesTo('team_memberships')).toHaveLength(1)
    expect(h.createNotification).not.toHaveBeenCalled()
  })
})

describe('admin team roster API: DELETE removes or disbands a team', () => {
  it('rejects a body with no team id before writing', async () => {
    const status = await statusOf(() => DELETE(event({ disband: true }, ADMIN_USER)))

    expect(status).toBe(400)
    expect(h.state.writes).toEqual([])
  })

  it('returns 404 for an unknown team and writes nothing', async () => {
    h.state.reads.teams = h.ok(null)

    const status = await statusOf(() => DELETE(event({ teamId: 'missing' }, ADMIN_USER)))

    expect(status).toBe(404)
    expect(h.state.writes).toEqual([])
  })

  it('disband only flips the status and keeps the team approved', async () => {
    await DELETE(event({ teamId: 't-1', disband: true }, ADMIN_USER))

    const teamUpdate = writesTo('teams')
    expect(teamUpdate).toHaveLength(1)
    expect(teamUpdate[0].values).toEqual({ status: 'disbanded' })
    expect(h.logAdminAction).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: 'team_disbanded' })
    )
  })

  it('removal disables the team and closes every active roster spot', async () => {
    const res = await DELETE(event({ teamId: 't-1' }, ADMIN_USER))

    expect(res.status).toBe(200)
    const [teamUpdate] = writesTo('teams')
    expect(teamUpdate.values).toMatchObject({
      approval_status: 'disabled',
      status: 'disbanded',
      approved_by_profile_id: 'admin-1',
    })
    const [rosterClose] = writesTo('team_memberships')
    expect(rosterClose.values).toMatchObject({ is_active: false })
    expect(rosterClose.filters).toContainEqual(['eq', ['team_id', 't-1']])
    expect(h.logAdminAction).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: 'team_removed' })
    )
  })
})

describe('admin team roster API: PATCH removes one player', () => {
  it('rejects a body with neither a profile nor a membership before writing', async () => {
    const status = await statusOf(() => PATCH(event({ teamId: 't-1' }, ADMIN_USER)))

    expect(status).toBe(400)
    expect(h.state.writes).toEqual([])
  })

  it('returns 404 when no active spot matches and writes nothing', async () => {
    const status = await statusOf(() =>
      PATCH(event({ teamId: 't-1', membershipId: 7 }, ADMIN_USER))
    )

    expect(status).toBe(404)
    expect(h.state.writes).toEqual([])
  })

  it('closes the matched spot by its own id instead of deleting it', async () => {
    h.state.reads.team_memberships = h.ok({
      id: 7,
      role: 'player',
      profile_id: 'player-2',
      player_name: 'Penguinz',
    })

    const res = await PATCH(event({ teamId: 't-1', membershipId: 7 }, ADMIN_USER))

    expect(res.status).toBe(200)
    const [close] = writesTo('team_memberships')
    expect(close.op).toBe('update')
    expect(close.values).toMatchObject({ is_active: false })
    expect(close.filters).toContainEqual(['eq', ['id', 7]])
    expect(h.logAdminAction).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: 'team_player_removed', targetId: '7' })
    )
  })
})

describe('admin team roster API: PUT re-points a roster slot at a Riot ID', () => {
  it('rejects a missing or non-numeric membership id before resolving', async () => {
    const status = await statusOf(() => PUT(event({ riotId: 'Penguin#1234' }, ADMIN_USER)))

    expect(status).toBe(400)
    expect(h.resolveRosterIdentity).not.toHaveBeenCalled()
    expect(h.state.writes).toEqual([])
  })

  it('rejects a missing Riot ID before writing', async () => {
    const status = await statusOf(() => PUT(event({ membershipId: 7 }, ADMIN_USER)))

    expect(status).toBe(400)
    expect(h.state.writes).toEqual([])
  })

  it('returns 404 for an unknown roster slot and writes nothing', async () => {
    const status = await statusOf(() =>
      PUT(event({ membershipId: 7, riotId: 'Penguin#1234' }, ADMIN_USER))
    )

    expect(status).toBe(404)
    expect(h.state.writes).toEqual([])
  })

  it('maps a second open spot for the same player to 409', async () => {
    h.state.reads.team_memberships = h.ok({
      id: 7,
      team_id: 't-1',
      profile_id: null,
      player_name: null,
      puuid: null,
    })
    h.state.writeResults.team_memberships = { data: null, error: { code: '23505' } }

    const status = await statusOf(() =>
      PUT(event({ membershipId: 7, riotId: 'Penguin#1234' }, ADMIN_USER))
    )

    expect(status).toBe(409)
    expect(h.logAdminAction).not.toHaveBeenCalled()
  })

  it('keeps the existing profile when the Riot ID has no linked account', async () => {
    h.state.reads.team_memberships = h.ok({
      id: 7,
      team_id: 't-1',
      profile_id: 'player-2',
      player_name: 'Penguinz',
      puuid: null,
    })

    await PUT(event({ membershipId: 7, riotId: 'Penguin#1234' }, ADMIN_USER))

    const [update] = writesTo('team_memberships')
    expect(update.values).toEqual({ player_name: 'Penguinz', puuid: null, profile_id: 'player-2' })
    expect(update.filters).toContainEqual(['eq', ['id', 7]])
  })

  it('uses the picked PUUID when the admin chose an account from the team matches', async () => {
    h.state.reads.team_memberships = h.ok({
      id: 7,
      team_id: 't-1',
      profile_id: null,
      player_name: null,
      puuid: null,
    })

    const res = await PUT(
      event({ membershipId: 7, riotId: 'Penguin#1234', puuid: 'puu-1' }, ADMIN_USER)
    )

    expect(h.resolveRosterIdentityByPuuid).toHaveBeenCalledWith('Penguin#1234', 'puu-1')
    expect(h.resolveRosterIdentity).not.toHaveBeenCalled()
    expect(await res.json()).toEqual({
      success: true,
      slot: { playerName: 'Penguin', puuid: 'puu-1', hasPuuid: true, hasProfile: false },
    })
    expect(h.logAdminAction).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: 'team_player_identity_set' })
    )
  })
})
