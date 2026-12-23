import { describe, expect, it } from 'vitest'
import { NO_SEASON, resolveAdminSeason, resolveAdminTab } from './view'

const params = (query = '') => new URLSearchParams(query)
const seasons = [
  { id: 's5', is_active: true },
  { id: 's4', is_active: false },
]

describe('resolveAdminTab', () => {
  it('opens a linked tab over the remembered one', () => {
    expect(resolveAdminTab(params('tab=signups'), 'users')).toBe('signups')
  })

  it('falls back to the remembered tab, then Matches', () => {
    expect(resolveAdminTab(params('tab=nonsense'), 'users')).toBe('users')
    expect(resolveAdminTab(params(), 'nonsense')).toBe('matches')
    expect(resolveAdminTab(params(), undefined)).toBe('matches')
  })
})

describe('resolveAdminSeason', () => {
  it('opens the remembered season, all seasons, or no season', () => {
    expect(resolveAdminSeason(params(), 's4', seasons)).toBe('s4')
    expect(resolveAdminSeason(params(), 'all', seasons)).toBe('')
    expect(resolveAdminSeason(params(), NO_SEASON, seasons)).toBe(NO_SEASON)
  })

  it('uses the active season when nothing valid is remembered', () => {
    expect(resolveAdminSeason(params(), undefined, seasons)).toBe('s5')
    expect(resolveAdminSeason(params(), 'deleted', seasons)).toBe('s5')
    expect(resolveAdminSeason(params(), undefined, [])).toBe('')
  })

  it('opens a link to one match or team on the active season', () => {
    expect(resolveAdminSeason(params('tab=matches&match=m1'), 's4', seasons)).toBe('s5')
    expect(resolveAdminSeason(params('tab=teams&team=t1'), 's4', seasons)).toBe('s5')
  })
})
