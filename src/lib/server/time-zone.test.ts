import { describe, expect, it } from 'vitest'
import { installRequestTimeZone, readTimeZone, requestTimeZone, withTimeZone } from './time-zone'

installRequestTimeZone()

const releaseAt = new Date('2026-12-13T20:00:00Z')
const hourOptions: Intl.DateTimeFormatOptions = { hour: 'numeric', hour12: false }

describe('readTimeZone', () => {
  it('accepts real IANA zones', () => {
    expect(readTimeZone('America/New_York')).toBe('America/New_York')
    expect(readTimeZone('Europe/London')).toBe('Europe/London')
  })

  it('rejects anything else', () => {
    expect(readTimeZone(undefined)).toBeNull()
    expect(readTimeZone('')).toBeNull()
    expect(readTimeZone('Not/AZone')).toBeNull()
    expect(readTimeZone('x'.repeat(100))).toBeNull()
  })
})

describe('requestTimeZone', () => {
  it("uses the reader's zone", () => {
    expect(requestTimeZone('America/New_York')).toBe('America/New_York')
  })

  it('uses league time when there is no usable cookie', () => {
    expect(requestTimeZone(undefined)).toBe('America/Chicago')
    expect(requestTimeZone('nonsense')).toBe('America/Chicago')
  })
})

describe('withTimeZone', () => {
  it('formats dates without a zone in the request zone', () => {
    withTimeZone('America/New_York', () => {
      expect(releaseAt.toLocaleString('en-US', hourOptions)).toBe('15')
      expect(releaseAt.toLocaleTimeString('en-US', hourOptions)).toBe('15')
      expect(new Intl.DateTimeFormat('en-US', hourOptions).format(releaseAt)).toBe('15')
      expect(releaseAt.toLocaleDateString('en-US', { timeZoneName: 'short' }).endsWith('EST')).toBe(
        true
      )
    })
  })

  it('leaves an explicit zone alone', () => {
    withTimeZone('America/New_York', () => {
      expect(releaseAt.toLocaleString('en-US', { ...hourOptions, timeZone: 'UTC' })).toBe('20')
    })
  })

  it('keeps the zone across awaits within the request', async () => {
    await withTimeZone('Asia/Tokyo', async () => {
      await Promise.resolve()
      expect(releaseAt.toLocaleString('en-US', hourOptions)).toBe('05')
    })
  })

  it('changes nothing outside a request', () => {
    const outside = releaseAt.toLocaleString('en-US', hourOptions)
    expect(outside).toBe(new Date(releaseAt).toLocaleString('en-US', hourOptions))
  })

  it('keeps Intl.DateTimeFormat working as a constructor', () => {
    expect(new Intl.DateTimeFormat('en-US')).toBeInstanceOf(Intl.DateTimeFormat)
    expect(Intl.DateTimeFormat.supportedLocalesOf(['en-US'])).toEqual(['en-US'])
  })
})
