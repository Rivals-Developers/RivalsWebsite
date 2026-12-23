import { describe, expect, it } from 'vitest'
import { toSameSitePath } from './same-site-path'

describe('toSameSitePath', () => {
  it('keeps same-site paths with queries and hashes', () => {
    expect(toSameSitePath(' /matches/1?tab=a#b ')).toBe('/matches/1?tab=a#b')
    expect(toSameSitePath('/')).toBe('/')
  })

  it('drops anything a browser would send off-site', () => {
    for (const value of [
      '//evil.com',
      '/\\evil.com',
      '/\t/evil.com',
      'https://evil.com',
      '//',
      '',
      null,
      undefined,
      42,
    ]) {
      expect(toSameSitePath(value), String(value)).toBeNull()
    }
  })
})
