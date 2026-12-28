import { describe, expect, it, vi } from 'vitest'

vi.mock('#lib/supabase/admin.ts', () => ({ supabaseAdmin: {} }))

import { currentTeamSeasons } from './sides'

const NOW = new Date('2026-12-28T12:00:00Z')
const season = (id: string, over: object = {}) => ({ id, is_active: false, ...over })

describe('currentTeamSeasons', () => {
  it.each([
    ['one that has not started', { starts_on: '2027-01-10' }],
    ['one still taking signups', { signups_open: true }],
    [
      'one that started without being marked active',
      { starts_on: '2026-12-20', ends_on: '2027-03-01' },
    ],
  ])('counts %s', (_label, over) => {
    expect(currentTeamSeasons([season('next', over)], NOW)).toEqual(['next'])
  })

  it('leaves out finished seasons and another league’s next one', () => {
    const past = season('past', { starts_on: '2026-08-01', ends_on: '2026-11-01' })
    const external = season('ext', { kind: 'external', starts_on: '2027-01-10' })
    expect(currentTeamSeasons([past, external], NOW)).toEqual([])
  })

  it('puts the running season first, but the next one ahead of an active season that is over', () => {
    const next = season('next', { starts_on: '2027-01-10' })
    const active = (ends_on: string, kind = 'rivals') =>
      season('active', { is_active: true, starts_on: '2026-08-01', ends_on, kind })
    expect(currentTeamSeasons([next, active('2027-01-05')], NOW)).toEqual(['active', 'next'])
    expect(currentTeamSeasons([next, active('2026-11-01')], NOW)).toEqual(['next', 'active'])
    expect(currentTeamSeasons([next, active('2027-01-05', 'external')], NOW)).toEqual([
      'next',
      'active',
    ])
  })
})
