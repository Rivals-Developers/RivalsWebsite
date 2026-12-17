import { describe, expect, it } from 'vitest'
import { centralToUtc, parseCentralDateTime } from './central-time'

it('reads date input as Central wall-clock time in both seasons', () => {
  expect(parseCentralDateTime('2026-12-09T12:00')?.toISOString()).toBe('2026-12-09T18:00:00.000Z')
  expect(parseCentralDateTime('2027-07-09T12:00')?.toISOString()).toBe('2027-07-09T17:00:00.000Z')
})

it('rejects invalid, skipped and repeated wall-clock times', () => {
  expect(parseCentralDateTime('')).toBeNull()
  expect(parseCentralDateTime('2027-02-29T12:00')).toBeNull()
  expect(parseCentralDateTime('2027-03-14T02:30')).toBeNull()
  expect(parseCentralDateTime('2026-11-01T01:30')).toBeNull()
})

describe('centralToUtc', () => {
  it('applies standard and daylight time', () => {
    expect(centralToUtc(2026, 11, 27, 19, 0).toISOString()).toBe('2026-11-28T01:00:00.000Z')
    expect(centralToUtc(2027, 7, 4, 19, 0).toISOString()).toBe('2027-07-05T00:00:00.000Z')
  })

  it('gets the days DST starts and ends right', () => {
    // Daylight time ends 1 Nov 2026 and starts 14 Mar 2027.
    expect(centralToUtc(2026, 11, 1, 19, 0).toISOString()).toBe('2026-11-02T01:00:00.000Z')
    expect(centralToUtc(2027, 3, 14, 19, 0).toISOString()).toBe('2027-03-15T00:00:00.000Z')
  })
})
