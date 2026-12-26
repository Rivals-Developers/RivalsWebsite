import { expect, test } from '@playwright/test'
import { admin, north, south } from './league'
import { open, signIn } from './session'

const newcomer = /E2E ?Newcomer/ // Signing up, in another test, renames them.

test('a captain asks an available player to sub, and the page remembers it', async ({
  browser,
}) => {
  const boss = await signIn(browser, admin.name)
  const res = await boss.request.post('/api/admin/matches', {
    data: {
      teamAId: north.id,
      teamBId: south.id,
      bestOf: 3,
      stage: 'regular',
      scheduledAt: new Date(Date.now() + 60 * 60_000).toISOString(),
    },
  })
  expect(res.ok(), await res.text()).toBe(true)
  const matchId = (await res.json()).match.id

  const player = await signIn(browser, newcomer)
  await open(player, '/subs')
  // Every day and role, so the test passes whatever day it runs on.
  for (const day of await player.getByRole('checkbox').all()) await day.check()
  await player.getByRole('button', { name: 'I can sub' }).click()
  await expect(player.getByText('You’re available until')).toBeVisible()

  const captain = await signIn(browser, north.players[0]!.name)
  await open(captain, `/subs?match=${matchId}`)
  const row = captain.getByRole('listitem').filter({ hasText: newcomer })
  await expect(row.getByRole('button')).toBeDisabled()
  await captain.getByLabel('Who’s out').selectOption({ index: 2 })
  await row.getByRole('button').click()
  await expect(row.getByRole('button')).toHaveText('Asked')

  await captain.reload({ waitUntil: 'networkidle' })
  await expect(row.getByRole('button')).toHaveText('Asked')
  await expect(row.getByRole('button')).toBeDisabled()
  await expect(row).toContainText(/Your team already asked E2E ?Newcomer about this match\./)
})
