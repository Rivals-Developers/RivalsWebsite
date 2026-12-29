import { expect, it } from 'vitest'
import { pickedMaps } from './picked-maps.ts'

it('reads the picks and decider from a saved veto log, in order', () => {
  expect(
    pickedMaps({
      veto_run: null,
      map_vetoes: [
        'NVG bans Sunset',
        'NVG picks Haven · VP starts Defender',
        'VP picks Lotus',
        'Breeze decider',
      ],
    })
  ).toEqual(['haven', 'lotus', 'breeze'])
})

it('keeps the place of a pick it has no art for, so the next map is not shown instead', () => {
  expect(
    pickedMaps({ veto_run: null, map_vetoes: ['NVG picks Newmap', 'VP picks Lotus'] })
  ).toEqual(['NVG picks Newmap', 'lotus'])
})

it('has no maps without a veto', () => {
  expect(pickedMaps({ veto_run: null, map_vetoes: null })).toEqual([])
})
