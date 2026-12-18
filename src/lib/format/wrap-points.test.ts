import { describe, expect, it } from 'vitest'
import { wrapPoints } from './wrap-points'

describe('wrapPoints', () => {
  it('splits after dots, underscores and hyphens', () => {
    expect(wrapPoints('Virtuous.Proletariat')).toEqual(['Virtuous.', 'Proletariat'])
    expect(wrapPoints('a_b-c')).toEqual(['a_', 'b-', 'c'])
  })

  it('leaves plain and trailing-punctuation names whole', () => {
    expect(wrapPoints('Lorax')).toEqual(['Lorax'])
    expect(wrapPoints('Team.')).toEqual(['Team.'])
  })
})
