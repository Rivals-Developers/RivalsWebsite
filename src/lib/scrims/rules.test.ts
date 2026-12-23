import { describe, expect, it } from 'vitest'
import { fitWithMine, personalTeam, slots, type ScrimRequest } from './rules'

const T = (iso: string) => new Date(`2026-12-09T${iso}:00.000Z`)
const team = { id: 'a', name: 'A', tag: null, logo_url: null }
const request = (start: string, end: string, extra: Partial<ScrimRequest> = {}): ScrimRequest =>
  ({
    id: start,
    team,
    window_start: T(start),
    window_end: T(end),
    map_count: 2,
    maps: [],
    note: '',
    status: 'open',
    offers: [],
    booked: null,
    ...extra,
  }) as ScrimRequest
const iso = (ds: Date[]) => ds.map((d) => d.toISOString().slice(11, 16))

describe('slots', () => {
  it('lists every 15 minutes before the window ends', () => {
    expect(iso(slots(request('18:00', '19:00'), T('17:00')))).toEqual([
      '18:00',
      '18:15',
      '18:30',
      '18:45',
    ])
  })

  it('keeps the grid from the original start and skips the current slot', () => {
    expect(iso(slots(request('18:00', '20:00'), T('19:10')))).toEqual(['19:15', '19:30', '19:45'])
    expect(iso(slots(request('18:00', '20:00'), T('19:30')))).toEqual(['19:45'])
  })
})

describe('personalTeam', () => {
  it('names a pickup side after the display name', () => {
    expect(personalTeam({ id: 'p', display_name: 'Rize' }).name).toBe('Rize Team')
  })

  it('never falls back to the email address, which is shown to everyone', () => {
    // The profile carries an email; the name must not use it when there's no display name.
    const profile = { id: 'p', display_name: '', email: 'someone@example.com' }
    expect(personalTeam(profile).name).toBe('Player Team')
  })
})

describe('fitWithMine', () => {
  it('merges overlapping windows of mine into one range', () => {
    const mine = [request('18:00', '20:00'), request('19:00', '21:00')]
    const ranges = fitWithMine(mine, request('17:00', '23:00'), T('12:00'))
    expect(ranges.map((r) => iso([r.start, r.end]))).toEqual([['18:00', '21:00']])
  })

  it('drops overlaps with no start time left to offer', () => {
    const mine = [request('18:00', '19:00'), request('21:00', '22:00')]
    const ranges = fitWithMine(mine, request('17:00', '23:00'), T('19:00'))
    expect(ranges.map((r) => iso([r.start, r.end]))).toEqual([['21:00', '22:00']])
  })
})
