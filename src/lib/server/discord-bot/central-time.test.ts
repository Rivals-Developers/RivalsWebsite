import { describe, expect, it } from 'vitest'
import { CREATE_MATCH, SET_TIME } from './commands'
import {
  eveningTimeChoices,
  parseClock,
  parseDay,
  parseMatchTime,
  parseZone,
  upcomingDayChoices,
  type ZoneCode,
} from './central-time'

// Tuesday 24 November 2026, noon in Chicago (CST, UTC-6).
const NOW = new Date('2026-11-24T18:00:00Z')

function iso(date: string, time: string, zone: ZoneCode | null = null, now = NOW) {
  const parsed = parseMatchTime(date, time, now, zone)
  return parsed.ok ? parsed.iso : parsed.error
}

describe('parseMatchTime', () => {
  it('reads weekdays, today and tomorrow', () => {
    expect(iso('fri', '7pm')).toBe('2026-11-28T01:00:00.000Z')
    expect(iso('Friday', '7 PM')).toBe('2026-11-28T01:00:00.000Z')
    expect(iso('tue', '8pm')).toBe('2026-11-25T02:00:00.000Z')
    expect(iso('today', '8:30pm')).toBe('2026-11-25T02:30:00.000Z')
    expect(iso('tomorrow', '7pm')).toBe('2026-11-26T01:00:00.000Z')
  })

  it('reads numeric and written dates', () => {
    expect(iso('11/28', '7:30 PM')).toBe('2026-11-29T01:30:00.000Z')
    expect(iso('11/28/2026', '7:30pm')).toBe('2026-11-29T01:30:00.000Z')
    expect(iso('2026-11-28', '19:30')).toBe('2026-11-29T01:30:00.000Z')
    expect(iso('Nov 28', '7.30pm')).toBe('2026-11-29T01:30:00.000Z')
    expect(iso('Sat, Nov 28th', '7:30 pm ct')).toBe('2026-11-29T01:30:00.000Z')
    expect(iso('28 November', 'noon')).toBe('2026-11-28T18:00:00.000Z')
  })

  it('takes next year for a month and day that already passed', () => {
    expect(iso('Jan 5', '7pm')).toBe('2027-01-06T01:00:00.000Z')
    expect(iso('7/4', '7pm')).toBe('2027-07-05T00:00:00.000Z')
  })

  it('explains what it could not read', () => {
    expect(iso('someday', '7pm')).toContain("couldn't read the date")
    expect(iso('2/30', '7pm')).toContain("couldn't read the date")
    expect(iso('fri', '7:30')).toContain("couldn't read the time")
    expect(iso('fri', '13pm')).toContain("couldn't read the time")
    expect(iso('today', '9am')).toContain('already passed')
  })
})

describe('timezones', () => {
  it('reads the time in the timezone picked, Central without one', () => {
    expect(iso('fri', '8pm', 'ET')).toBe('2026-11-28T01:00:00.000Z')
    expect(iso('fri', '7pm', 'CT')).toBe('2026-11-28T01:00:00.000Z')
    expect(iso('fri', '6pm', 'MT')).toBe('2026-11-28T01:00:00.000Z')
    expect(iso('fri', '5pm', 'PT')).toBe('2026-11-28T01:00:00.000Z')
    expect(iso('fri', '7pm')).toBe('2026-11-28T01:00:00.000Z')
  })

  it('reads one typed after the time', () => {
    for (const time of ['8pm ET', '8:00 PM est', '8pm EDT', '8p eastern', '20:00 ET']) {
      expect(iso('fri', time)).toBe('2026-11-28T01:00:00.000Z')
    }
    expect(iso('fri', '5pm PST')).toBe('2026-11-28T01:00:00.000Z')
    expect(iso('fri', '6pm mountain')).toBe('2026-11-28T01:00:00.000Z')
    expect(iso('fri', '8pm ET', 'ET')).toBe('2026-11-28T01:00:00.000Z')
  })

  it('refuses a typed timezone that disagrees with the one picked', () => {
    expect(iso('fri', '8pm ET', 'PT')).toContain('typed Eastern time but picked Pacific')
  })

  it('follows daylight saving', () => {
    expect(iso('7/4', '8pm', 'ET')).toBe('2027-07-05T00:00:00.000Z')
    expect(iso('7/4', '8pm EST')).toBe('2027-07-05T00:00:00.000Z')
  })

  it('counts "today" from the day it is in that timezone', () => {
    // 11:30 PM Tuesday in Chicago, already Wednesday in New York.
    const late = new Date('2026-11-25T05:30:00Z')
    expect(iso('today', '8pm', 'ET', late)).toBe('2026-11-26T01:00:00.000Z')
    expect(upcomingDayChoices(late, 'ET')[0]!.value).toBe('2026-11-25')
    expect(upcomingDayChoices(late)[0]!.value).toBe('2026-11-24')
  })

  it('knows every timezone the commands offer', () => {
    for (const command of [SET_TIME, CREATE_MATCH]) {
      const option = command.options.find((o) => o.name === 'timezone')
      const values = option && 'choices' in option ? option.choices.map((c) => String(c.value)) : []
      expect(values).toHaveLength(4)
      for (const value of values) expect(parseZone(value)).toBe(value)
    }
    expect(parseZone('')).toBeNull()
    expect(parseZone('toString')).toBeNull()
  })
})

describe('parseDay and parseClock', () => {
  it('reads the pieces', () => {
    expect(parseDay('thurs', NOW)).toEqual({ year: 2026, month: 11, day: 26 })
    expect(parseDay('mar 3', NOW)).toEqual({ year: 2027, month: 3, day: 3 })
    expect(parseClock('12am')).toEqual({ hour: 0, minute: 0 })
    expect(parseClock('12pm')).toEqual({ hour: 12, minute: 0 })
    expect(parseClock('07:00')).toEqual({ hour: 7, minute: 0 })
    expect(parseClock('7')).toBeNull()
  })
})

describe('pickers', () => {
  it('offers the next two weeks of days in Central time', () => {
    const days = upcomingDayChoices(NOW)
    expect(days).toHaveLength(14)
    expect(days[0]).toEqual({ name: 'Today, Tue, Nov 24', value: '2026-11-24' })
    expect(days[3]).toEqual({ name: 'Fri, Nov 27', value: '2026-11-27' })
    // Every value reads back as the same day.
    for (const d of days) expect(iso(d.value, '11:30pm')).not.toContain("couldn't")
  })

  it('offers evening times that read back', () => {
    const times = eveningTimeChoices()
    expect(times[0]).toEqual({ name: '5:00 PM CT', value: '5:00 PM' })
    expect(times.at(-1)).toEqual({ name: '11:00 PM CT', value: '11:00 PM' })
    for (const t of times) expect(parseClock(t.value)).not.toBeNull()
  })
})
