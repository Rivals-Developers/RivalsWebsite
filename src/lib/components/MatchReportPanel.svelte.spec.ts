import { expect, it } from 'vitest'
import { render } from 'vitest-browser-svelte'
import MatchReportPanel from './MatchReportPanel.svelte'

const show = (props: object = {}) =>
  render(MatchReportPanel, {
    matchId: 'm1',
    teamA: { id: 'a', name: 'Alpha' },
    teamB: { id: 'b', name: 'Bravo' },
    hasStats: false,
    siteVeto: null,
    report: { latest: null },
    ...props,
  } as never)
const isOpen = () => document.querySelector('[aria-expanded]')?.getAttribute('aria-expanded')

// The server only offers the panel once a match has started, whatever its status says.
it('starts open while the match is waiting on results', async () => {
  await show()
  expect(isOpen()).toBe('true')
})

it('starts closed once the results are in', async () => {
  await show({ hasStats: true })
  expect(isOpen()).toBe('false')
})
