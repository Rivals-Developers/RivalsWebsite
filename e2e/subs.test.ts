import { expect, test } from '@playwright/test'
import { north } from './league'
import { open, signIn } from './session'

const newcomer = /E2E ?Newcomer/ // Signing up, in another test, renames them.

test('a captain asks an unsigned player to join, and the page remembers it', async ({
  browser,
}) => {
  const player = await signIn(browser, newcomer)
  await open(player, '/subs')
  // Every day and role, so the test passes whatever day it runs on.
  for (const day of await player.getByRole('checkbox').all()) await day.check()
  await player.getByRole('button', { name: 'List me' }).click()
  await expect(player.getByText('You’re listed until')).toBeVisible()

  // A player who is already on a team can’t be listed.
  const signed = await signIn(browser, north.players[1]!.name)
  await open(signed, '/subs')
  await expect(signed.getByText(`You’re on ${north.name}`)).toBeVisible()

  const captain = await signIn(browser, north.players[0]!.name)
  await open(captain, '/subs')
  const pick = captain
    .getByRole('button', { name: newcomer })
    .and(captain.locator('[aria-pressed]'))
  const ask = captain.getByRole('button', { name: /^Ask/ })
  await expect(ask).toHaveCount(0)
  await captain
    .getByRole('button', { name: /^Cover for / })
    .nth(1)
    .click()
  await pick.click()
  await ask.click()
  await expect(ask).toHaveText(/^Asked E2E ?Newcomer$/)

  await captain.reload({ waitUntil: 'networkidle' })
  await pick.click()
  await expect(ask).toHaveText(/^Asked/)
  await expect(ask).toBeDisabled()
  await expect(captain.getByText(/Your team already asked E2E ?Newcomer to join\./)).toBeVisible()
})
