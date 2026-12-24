import { describe, expect, it } from 'vitest'
import { parseCentralDateTime } from '#lib/central-time.ts'
import {
  addDaysIso,
  calendarDays,
  clipToDayTrack,
  formatHourRange,
  formatHourShort,
  formatMapsSummary,
  nowTrackRow,
  resolveGhostPlacement,
  slotDate,
  toPostMaps,
} from './composer'

const ct = (iso: string) => parseCentralDateTime(iso)!

describe('calendarDays & slotDate', () => {
  it('advances dates cleanly across month and year boundaries', () => {
    expect(addDaysIso('2026-12-30', 3)).toBe('2027-01-02')
  })

  it('resolves hour 24 as midnight of the next Central day', () => {
    expect(+slotDate('2026-12-16', 24)!).toBe(+ct('2026-12-17T00:00'))
    expect(+slotDate('2026-12-16', 25)!).toBe(+ct('2026-12-17T01:00'))
  })

  it('still gives the 1 AM column end on fall-back night, when that hour happens twice', () => {
    // Central time falls back on Sun 1 Nov 2026 at 2 AM, so 01:00 that night is ambiguous.
    const end = slotDate('2026-10-31', 25)
    expect(end).not.toBeNull()
    // 01:00 CDT is 06:00 UTC and 01:00 CST is 07:00 UTC; either reading is fine.
    expect(+end! >= +new Date('2026-11-01T06:00:00Z')).toBe(true)
    expect(+end! <= +new Date('2026-11-01T07:00:00Z')).toBe(true)
  })

  it('starts on today while today still has evening slots left', () => {
    const days = calendarDays(ct('2026-12-16T18:30'))
    expect(days).toHaveLength(7)
    expect(days[0]).toBe('2026-12-16')
    expect(days[6]).toBe('2026-12-22')
  })

  it('keeps today at 11:30 PM because midnight (12 AM) is still upcoming', () => {
    const days = calendarDays(ct('2026-12-16T23:30'))
    expect(days[0]).toBe('2026-12-16')
  })
})

describe('resolveGhostPlacement', () => {
  const now = ct('2026-12-16T17:15') // 5:15 PM CT

  it('places a 2-hour block directly on a valid future slot', () => {
    const ghost = resolveGhostPlacement({
      dayIso: '2026-12-16',
      hoveredHour: 19,
      duration: 2,
      now,
      placed: [],
    })
    expect(ghost).not.toBeNull()
    expect(ghost).toMatchObject({
      dayIso: '2026-12-16',
      startHour: 19,
      duration: 2,
      blocked: false,
    })
    expect(+ghost!.start).toBe(+ct('2026-12-16T19:00'))
    expect(+ghost!.end).toBe(+ct('2026-12-16T21:00'))
  })

  it('lets a late block run past midnight in the same column', () => {
    const ghost = resolveGhostPlacement({
      dayIso: '2026-12-17',
      hoveredHour: 23,
      duration: 3,
      now,
      placed: [],
    })
    expect(ghost).toMatchObject({ startHour: 23, duration: 3, blocked: false })
    expect(+ghost!.end).toBe(+ct('2026-12-18T02:00'))
  })

  it('clamps multi-hour blocks so they do not extend past 6 AM, the column’s end', () => {
    const ghost = resolveGhostPlacement({
      dayIso: '2026-12-17',
      hoveredHour: 29,
      duration: 3,
      now,
      placed: [],
    })
    expect(ghost).toMatchObject({ startHour: 27, duration: 3, blocked: false })
    expect(+ghost!.start).toBe(+ct('2026-12-18T03:00'))
    expect(+ghost!.end).toBe(+ct('2026-12-18T06:00'))
  })

  it('offers morning hours too', () => {
    const ghost = resolveGhostPlacement({
      dayIso: '2026-12-17',
      hoveredHour: 9,
      duration: 1,
      now,
      placed: [],
    })
    expect(+ghost!.start).toBe(+ct('2026-12-17T09:00'))
  })

  it('places a block at a quarter past the hour', () => {
    const ghost = resolveGhostPlacement({
      dayIso: '2026-12-16',
      hoveredHour: 19.25,
      duration: 2,
      now,
      placed: [],
    })
    expect(+ghost!.start).toBe(+ct('2026-12-16T19:15'))
    expect(+ghost!.end).toBe(+ct('2026-12-16T21:15'))
  })

  it('returns null when the slot is in the past', () => {
    expect(
      resolveGhostPlacement({
        dayIso: '2026-12-16',
        hoveredHour: 17,
        duration: 2,
        now,
        placed: [],
      })
    ).toBeNull()
  })

  it('marks overlapping draft blocks as blocked but allows adjacent blocks', () => {
    const existing = [{ start: ct('2026-12-17T19:00'), end: ct('2026-12-17T21:00') }]
    const overlapping = resolveGhostPlacement({
      dayIso: '2026-12-17',
      hoveredHour: 18,
      duration: 2,
      now,
      placed: existing,
    })
    expect(overlapping?.blocked).toBe(true)

    const adjacentBefore = resolveGhostPlacement({
      dayIso: '2026-12-17',
      hoveredHour: 17,
      duration: 2,
      now,
      placed: existing,
    })
    expect(adjacentBefore?.blocked).toBe(false)

    const adjacentAfter = resolveGhostPlacement({
      dayIso: '2026-12-17',
      hoveredHour: 21,
      duration: 2,
      now,
      placed: existing,
    })
    expect(adjacentAfter?.blocked).toBe(false)
  })
})

describe('map & formatting helpers', () => {
  it('converts mixed concrete maps and wildcards into valid server payloads', () => {
    expect(toPostMaps(2, ['Haven'])).toEqual({ map_count: 2, maps: ['Haven'] })
    expect(toPostMaps(3, [])).toEqual({ map_count: 3, maps: [] })
    // One scrim map, picked from several the poster is happy with.
    expect(toPostMaps(1, ['Bind', 'Split', 'Haven'])).toEqual({
      map_count: 1,
      maps: ['Bind', 'Split', 'Haven'],
    })
  })

  it('formats block map summaries concisely', () => {
    expect(formatMapsSummary(1, [])).toBe('Any map')
    expect(formatMapsSummary(2, [])).toBe('Any map ×2')
    expect(formatMapsSummary(2, ['Haven', 'Split'])).toBe('Haven · Split')
    expect(formatMapsSummary(2, ['Haven'])).toBe('Haven + 1 any')
    expect(formatMapsSummary(1, ['Haven', 'Bind', 'Pearl'])).toBe('1 of Haven / Bind / Pearl')
  })

  it('formats hour labels and compact ranges across midnight', () => {
    expect(formatHourShort(15)).toBe('3 PM')
    expect(formatHourShort(24)).toBe('12 AM')
    expect(formatHourRange(19, 2)).toBe('7–9 PM')
    expect(formatHourRange(23, 2)).toBe('11 PM–1 AM')
    expect(formatHourShort(24.75)).toBe('12:45 AM')
    expect(formatHourRange(19.25, 2)).toBe('7:15–9:15 PM')
    expect(formatHourRange(23.5, 1)).toBe('11:30 PM–12:30 AM')
  })

  it('clips existing windows onto the 6 AM–6 AM track and computes the now line', () => {
    const clip = clipToDayTrack(ct('2026-12-16T19:00'), ct('2026-12-16T21:00'), '2026-12-16')
    expect(clip).toEqual({ startRow: 13, spanRows: 2 })
    expect(clipToDayTrack(ct('2026-12-17T19:00'), ct('2026-12-17T21:00'), '2026-12-16')).toBeNull()
    expect(nowTrackRow(ct('2026-12-16T16:30'), '2026-12-16')).toBe(10.5)
    expect(nowTrackRow(ct('2026-12-16T12:00'), '2026-12-16')).toBe(6)
    // 5 AM belongs to the previous day's column.
    expect(nowTrackRow(ct('2026-12-16T05:00'), '2026-12-16')).toBeNull()
    expect(nowTrackRow(ct('2026-12-17T05:00'), '2026-12-16')).toBe(23)
  })
})
