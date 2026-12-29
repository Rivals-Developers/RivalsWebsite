import { page } from 'vitest/browser'
import { expect, it } from 'vitest'
import { render } from 'vitest-browser-svelte'
import MatchReportPanel from './MatchReportPanel.svelte'

const props = {
  matchId: 'match',
  teamA: { id: 'a', name: 'Alpha' },
  teamB: { id: 'b', name: 'Bravo' },
  hasStats: false,
  report: { latest: null },
}

const isOpen = () => document.querySelector('[aria-expanded]')?.getAttribute('aria-expanded')

it('offers to submit results, not save a veto, once the site veto is complete', async () => {
  await render(MatchReportPanel, { ...props, siteVeto: 'complete' })
  await expect.element(page.getByRole('button', { name: 'Submit results' })).toBeDisabled()
  await expect.element(page.getByRole('button', { name: 'Save veto' })).not.toBeInTheDocument()
})

it('offers to save a pasted veto log when there is no site veto', async () => {
  await render(MatchReportPanel, { ...props, siteVeto: null })
  await expect.element(page.getByRole('button', { name: 'Save veto' })).toBeDisabled()
  await page.getByLabelText('Tracker links').fill('https://tracker.gg/valorant/match/1')
  await expect.element(page.getByRole('button', { name: 'Submit results' })).toBeEnabled()
})

// The server only offers the panel once a match has started, whatever its status says.
it('starts open while the match is waiting on results', async () => {
  await render(MatchReportPanel, { ...props, siteVeto: null })
  expect(isOpen()).toBe('true')
})

it('starts closed once the results are in', async () => {
  await render(MatchReportPanel, { ...props, siteVeto: null, hasStats: true })
  expect(isOpen()).toBe('false')
})
