import { describe, expect, it } from 'vitest'

import { currentMap } from './current-map.ts'

const picks = ['Haven', 'Lotus', 'Split']

describe('currentMap', () => {
  it('shows the first pick before a match starts', () => {
    expect(currentMap({ completed: false, picks, played: [] })).toBe('Haven')
  })

  it('moves to the next pick once a map is played, whatever its casing', () => {
    expect(currentMap({ completed: false, picks, played: ['HAVEN'] })).toBe('Lotus')
  })

  it('falls back to the last map played when the veto is unknown', () => {
    expect(currentMap({ completed: false, picks: [], played: ['Haven', 'Lotus'] })).toBe('Lotus')
  })

  it('shows the last map played, not an unused decider, once the match is over', () => {
    expect(currentMap({ completed: true, picks, played: ['Haven', 'Lotus'] })).toBe('Lotus')
  })

  it('has no map before the veto or after a forfeit', () => {
    expect(currentMap({ completed: false, picks: [], played: [] })).toBeNull()
    expect(currentMap({ completed: true, picks, played: [] })).toBeNull()
  })
})
