import { expect, test } from '@playwright/test'
import { admin, newcomer } from './league'
import { open, signIn } from './session'

test('a player signs up, an admin sees it, and the player withdraws', async ({ browser }) => {
  const player = await signIn(browser, newcomer.name)
  await open(player, '/signup')
  await player.getByLabel('Riot ID name').fill('E2ENewcomer')
  await player.getByLabel('Riot ID tagline').fill('E2E')
  await player.locator('[name=discordHandle]').fill('e2e_newcomer')
  await player
    .getByLabel('Tracker link 1')
    .fill('https://tracker.gg/valorant/profile/riot/E2ENewcomer%23E2E/overview')
  await player.getByRole('button', { name: 'Submit signup' }).click()
  await expect(player.getByText('Pending', { exact: true })).toBeVisible()
  // Saving keeps the details in the form, ready to edit.
  await expect(player.getByLabel('Riot ID name')).toHaveValue('E2ENewcomer')
  await expect(player.getByLabel('Riot ID tagline')).toHaveValue('E2E')
  await expect(player.locator('[name=discordHandle]')).toHaveValue('e2e_newcomer')
  await expect(player.getByLabel('Tracker link 1')).toHaveValue(/E2ENewcomer%23E2E/)
  await expect(player.getByRole('button', { name: 'Update signup' })).toBeEnabled()

  const boss = await signIn(browser, admin.name)
  await open(boss, '/admin?tab=signups')
  await expect(boss.getByText('E2ENewcomer').first()).toBeVisible()

  player.on('dialog', (dialog) => dialog.accept())
  await player.getByRole('button', { name: 'Withdraw' }).click()
  await expect(player.getByRole('button', { name: 'Submit signup' })).toBeVisible()
})

test('admin pages and APIs turn away everyone but admins', async ({ browser, page }) => {
  const player = await signIn(browser, /E2E ?Newcomer/) // Signing up renames them.
  for (const visitor of [page, player]) {
    const api = await visitor.request.get('/api/admin/matches')
    expect([401, 403]).toContain(api.status())
  }

  await page.goto('/admin')
  await expect(page).toHaveURL(/\/auth\/dev/)
  expect((await player.goto('/admin'))!.status()).toBe(403)
})
