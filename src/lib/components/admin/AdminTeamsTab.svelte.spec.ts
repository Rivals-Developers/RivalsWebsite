import { page } from 'vitest/browser'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-svelte'

import '../../../routes/layout.css'
import '#lib/styles/admin.css'
import AdminTeamsTab from './AdminTeamsTab.svelte'

const noop = () => {}

afterEach(() => vi.unstubAllGlobals())

describe('AdminTeamsTab', () => {
  it.each([320, 375])('keeps the team buttons inside the card at %ipx', async (width) => {
    await page.viewport(width, 800)
    // The Discord roster panel loads itself; it is not under test here.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ seasonOpen: false }))
    )

    const { container } = await render(AdminTeamsTab, {
      teamsSearch: '',
      createTeamName: '',
      createTeamTag: '',
      isCreatingTeam: false,
      displayedApprovedTeams: [{ id: 't1', name: 'Test Team', status: 'active', roster: [] }],
      addPlayerForm: {},
      users: [],
      teamEditForm: {},
      processingTeamId: null,
      matchSeasonOptions: [],
      adminMatchSeasonId: '',
      onMatchSeasonChange: noop,
      onTeamsSearchChange: noop,
      onCreateTeamNameChange: noop,
      onCreateTeamTagChange: noop,
      onCreateTeamLogoInput: noop,
      onCreateTeam: noop,
      onTeamEditChange: noop,
      onTeamLogoChange: noop,
      onSaveTeam: noop,
      onAddPlayerChange: noop,
      onAddPlayer: noop,
      onRemovePlayer: noop,
      onRemoveTeam: noop,
      onDisbandTeam: noop,
    })

    await expect.element(page.getByRole('link', { name: 'Open Team Page' })).toBeInTheDocument()
    const card = container.querySelector('#admin-team-t1')!.getBoundingClientRect()
    for (const name of ['Disband Team', 'Remove Team', 'Open Team Page']) {
      const role = name === 'Open Team Page' ? 'link' : 'button'
      const button = page.getByRole(role, { name }).element().getBoundingClientRect()
      expect(button.left, name).toBeGreaterThanOrEqual(card.left)
      expect(button.right, name).toBeLessThanOrEqual(card.right)
    }
  })
})
