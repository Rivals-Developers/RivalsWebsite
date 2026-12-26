import { describe, expect, it } from 'vitest'
import {
  bestStreak,
  compare,
  currentStreak,
  finishGroup,
  pointsFor,
  shareText,
  unknownClues,
  type CluePlayer,
} from './rivalsdle'

const answer: CluePlayer = {
  id: 'a',
  name: 'Kestrel',
  team: { name: 'Night Shift', tag: 'NS', logo: null },
  teamIds: ['ns6', 'lb4'],
  agents: ['Sova', 'Fade', 'Breach'],
  rank: 'Immortal 1',
  season: 3,
  acs: 214,
  finish: 2,
}
const marks = (over: Partial<CluePlayer>) =>
  compare({ ...answer, id: 'g', ...over }, answer).map((m) =>
    [m.result, { 1: 'up', 0: '', '-1': 'down' }[m.direction]].filter(Boolean).join(' ')
  )
const [TEAM, AGENT, RANK, SEASON, ACS, FINISH] = [0, 1, 2, 3, 4, 5]

describe('compare', () => {
  it('matches every clue for the answer itself', () => {
    expect(marks({})).toEqual(Array(6).fill('match'))
  })

  it('team: the same team name in another season matches, a past teammate is close', () => {
    const ns = { name: ' night shift', tag: null, logo: null }
    const other = { name: 'Lucky Break', tag: null, logo: null }
    expect(marks({ team: ns, teamIds: ['ns5'] })[TEAM]).toBe('match')
    expect(marks({ team: other, teamIds: ['lb4', 'lb6'] })[TEAM]).toBe('close')
    expect(marks({ team: other, teamIds: ['lb6'] })[TEAM]).toBe('miss')
  })

  it("top agent: close when it is in the answer's top three", () => {
    expect(marks({ agents: ['Fade'] })[AGENT]).toBe('close')
    expect(marks({ agents: ['Jett', 'Sova'] })[AGENT]).toBe('miss')
    expect(marks({ agents: ['sova'] })[AGENT]).toBe('match')
    expect(
      compare({ ...answer, id: 'g', agents: ['kayo'] }, { ...answer, agents: ['KAY/O', 'Harbor'] })[
        AGENT
      ].result
    ).toBe('match')
    expect(
      compare(
        { ...answer, id: 'g', agents: ['Harbour'] },
        { ...answer, agents: ['KAY/O', 'Harbor'] }
      )[AGENT].result
    ).toBe('close')
  })

  it('peak rank: close within the same rank, and the arrow points at the answer', () => {
    expect(marks({ rank: 'Immortal 3' })[RANK]).toBe('close down')
    expect(marks({ rank: 'Ascendant 3' })[RANK]).toBe('miss up')
    expect(marks({ rank: 'Radiant' })[RANK]).toBe('miss down')
    // Older imports wrote Immortal as RR; both of these read as Immortal 1.
    expect(marks({ rank: 'Immortal 20RR' })[RANK]).toBe('match')
  })

  it('first season: close when one apart', () => {
    expect(marks({ season: 2 })[SEASON]).toBe('close up')
    expect(marks({ season: 4 })[SEASON]).toBe('close down')
    expect(marks({ season: 5 })[SEASON]).toBe('miss down')
  })

  it('career ACS: a match within 5, close within 15', () => {
    expect(marks({ acs: 209 })[ACS]).toBe('match')
    expect(marks({ acs: 208 })[ACS]).toBe('close up')
    expect(marks({ acs: 229 })[ACS]).toBe('close down')
    expect(marks({ acs: 230 })[ACS]).toBe('miss down')
  })

  it('best finish: up means the answer finished better', () => {
    expect(marks({ finish: 3 })[FINISH]).toBe('close up')
    expect(marks({ finish: 1 })[FINISH]).toBe('close down')
    expect(marks({ finish: 5 })[FINISH]).toBe('miss up')
  })

  it('a clue missing on either side is unknown, never wrong', () => {
    const blank = { team: null, agents: [], rank: null, season: null, acs: null, finish: null }
    expect(marks(blank)).toEqual(Array(6).fill('unknown'))
    expect(compare(answer, { ...answer, ...blank }).every((m) => m.result === 'unknown')).toBe(true)
    expect(unknownClues({ ...answer, ...blank })).toBe(6)
    expect(unknownClues({ ...answer, rank: 'Unranked' })).toBe(1)
  })
})

it('groups finishes into champion, runner-up, 3rd, 4th to 8th, and the rest', () => {
  expect([1, 2, 3, 4, 8, 9, 14].map(finishGroup)).toEqual([1, 2, 3, 4, 4, 5, 5])
})

it('scores a finished game by its guesses, and an unfinished one not at all', () => {
  expect([1, 2, 3, 4, 5, 6].map((tries) => pointsFor({ solved: true, tries }))).toEqual([
    10, 8, 6, 5, 4, 3,
  ])
  expect(pointsFor({ solved: false, tries: 6 })).toBe(1)
  expect(pointsFor({ solved: false, tries: 5 })).toBe(0)
})

describe('streaks', () => {
  it('counts days in a row, across a month end', () => {
    expect(currentStreak(['2026-12-31', '2027-01-01', '2027-01-02'], '2027-01-02')).toBe(3)
  })
  it('stays alive until today has been missed', () => {
    expect(currentStreak(['2027-01-01'], '2027-01-02')).toBe(1)
    expect(currentStreak(['2027-01-01'], '2027-01-03')).toBe(0)
  })
  it('ends at a skipped day, but remembers the best run', () => {
    const days = ['2027-01-01', '2027-01-02', '2027-01-03', '2027-01-05']
    expect(currentStreak(days, '2027-01-05')).toBe(1)
    expect(bestStreak(days)).toBe(3)
    expect(bestStreak([])).toBe(0)
  })
})

describe('shareText', () => {
  const rows = [
    { marks: compare({ ...answer, rank: 'Immortal 2', acs: null, season: 6 }, answer) },
    { marks: compare(answer, answer) },
  ]
  it('is a grid without names', () => {
    expect(shareText({ number: 12, rows, solved: true, streak: 7, url: 'https://x.test/r' })).toBe(
      'Rivalsdle #12  2/6  🔥 7\n🟩🟩🟨⬛⬜🟩\n🟩🟩🟩🟩🟩🟩\n<https://x.test/r>'
    )
  })
  it('marks a miss with X and no streak', () => {
    expect(
      shareText({ number: 12, rows, solved: false, streak: 0, url: 'https://x.test/r' })
    ).toMatch(/^Rivalsdle #12 {2}X\/6\n/)
  })
})
