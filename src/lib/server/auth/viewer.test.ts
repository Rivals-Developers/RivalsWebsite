import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const db = vi.hoisted(() => ({ id: null as string | null, reads: 0 }))

vi.mock('#lib/supabase/admin.ts', () => {
  const query = {
    select: () => query,
    eq: () => query,
    maybeSingle: async () => {
      db.reads += 1
      return { data: db.id ? { id: db.id } : null, error: null }
    },
  }
  return { supabaseAdmin: { from: () => query } }
})

import { getViewerProfileId } from './viewer'

describe('getViewerProfileId', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    db.reads = 0
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('reads once for the layout and page of a request, and the pages after it', async () => {
    db.id = 'profile-1'
    const user = { sub: 'discord|known' }
    expect(await Promise.all([getViewerProfileId(user), getViewerProfileId(user)])).toEqual([
      'profile-1',
      'profile-1',
    ])
    expect(await getViewerProfileId(user)).toBe('profile-1')
    expect(db.reads).toBe(1)
  })

  it('looks again for a login that had no profile yet', async () => {
    db.id = null
    const user = { sub: 'discord|new' }
    expect(await getViewerProfileId(user)).toBeNull()
    db.id = 'profile-2'
    expect(await getViewerProfileId(user)).toBe('profile-2')
  })

  it('does not read for a signed-out visitor', async () => {
    expect(await getViewerProfileId(null)).toBeNull()
    expect(db.reads).toBe(0)
  })

  it('reuses profileId populated by hooks without querying the database', async () => {
    expect(
      await getViewerProfileId({ sub: 'discord|from-hooks', profileId: 'profile-hooks' })
    ).toBe('profile-hooks')
    expect(db.reads).toBe(0)
  })
})
