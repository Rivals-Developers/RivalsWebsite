import { describe, expect, it } from 'vitest'
import { normalizeBugPagePath } from './index'

describe('normalizeBugPagePath', () => {
  it('keeps same-site paths', () => {
    expect(normalizeBugPagePath(' /matches/1?tab=a#b ')).toBe('/matches/1?tab=a#b')
  })

  it('drops anything a browser would send off-site', () => {
    for (const value of ['//evil.com', '/\\evil.com', '/\t/evil.com', 'https://evil.com', '//']) {
      expect(normalizeBugPagePath(value), value).toBeNull()
    }
  })
})
