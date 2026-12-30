import { describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-svelte'
import { buildStageBrackets, type StageMatchInput } from '#lib/seasons/stage-brackets.ts'
import StageBracket from './StageBracket.svelte'

const team = (id: string) => ({ id, name: `Team ${id}`, tag: id })
const teams = Object.fromEntries(['A', 'B', 'C', 'D'].map((id) => [id, team(id)]))

const match = (id: string, designation: string, a: string, b: string, done: boolean) =>
  ({
    id,
    designation,
    status: done ? 'completed' : 'scheduled',
    teamAId: a,
    teamBId: b,
    scoreA: done ? 2 : 0,
    scoreB: 0,
    winnerId: done ? a : null,
    at: '2027-03-01T02:00:00Z',
    forfeit: false,
    roundsA: null,
    roundsB: null,
  }) satisfies StageMatchInput

const [swiss] = buildStageBrackets(
  [match('m1', '1-4 Swiss R1', 'A', 'D', true), match('m2', '1-4 Swiss R1', 'B', 'C', false)],
  { teamCount: 24 }
)
const stage = swiss!

describe('StageBracket', () => {
  it('is read-only without a pick callback: real matches link to their page', async () => {
    const { container } = await render(StageBracket, { stage, teams })
    const links = [...container.querySelectorAll('a')].map((a) => a.getAttribute('href'))
    expect(links).toEqual(['/matches/m1', '/matches/m2'])
    expect(container.querySelector('button')).toBeNull()
    // Round 2 isn't paired up yet.
    expect(container.textContent).toContain('TBD')
  })

  it('leaves the Grudge Match out of the LCQ, since it has its own tab', async () => {
    const [lcq] = buildStageBrackets([match('m3', 'LCQ Final', 'A', 'B', true)], { teamCount: 24 })
    const { container } = await render(StageBracket, { stage: lcq!, teams })
    expect(container.textContent).toContain('Final')
    expect(container.textContent).not.toContain('Grudge Match')
  })

  it('shows someone else’s picks without making them pickable', async () => {
    const screen = await render(StageBracket, { stage, teams, picks: { m1: 'D', m2: 'B' } })
    await expect.element(screen.getByRole('img', { name: 'Pick lost' })).toBeVisible()
    await expect.element(screen.getByRole('img', { name: 'Your pick' })).toBeVisible()
    expect(screen.container.querySelector('button')).toBeNull()
  })

  it('takes picks only on undecided matches, and clears a pick on a second press', async () => {
    const onPick = vi.fn()
    const screen = await render(StageBracket, { stage, teams, picks: { m2: 'B' }, onPick })
    // Not the decided match, and not the pairing nobody has posted.
    expect(screen.container.querySelectorAll('button')).toHaveLength(2)
    // Only the decided one links: buttons can't sit inside a link.
    const links = [...screen.container.querySelectorAll('a')]
    expect(links.map((a) => a.getAttribute('href'))).toEqual(['/matches/m1'])

    const current = screen.getByRole('button', { name: 'Pick Team B' })
    await expect.element(current).toHaveAttribute('aria-pressed', 'true')
    await screen.getByRole('button', { name: 'Pick Team C' }).click()
    await current.click()
    expect(onPick.mock.calls).toEqual([
      ['m2', 'C'],
      ['m2', null],
    ])
  })

  it('stops taking picks on a locked match', async () => {
    const { container } = await render(StageBracket, {
      stage,
      teams,
      lockedMatchIds: ['m2'],
      onPick: vi.fn(),
    })
    expect(container.querySelector('button')).toBeNull()
  })
})
