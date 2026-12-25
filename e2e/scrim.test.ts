import { expect, test } from '@playwright/test'
import { north, south } from './league'
import { open, signIn } from './session'

test('one captain posts a time, another offers, and both see the booked scrim', async ({
  browser,
}) => {
  const host = await signIn(browser, north.players[0]!.name)
  await open(host, '/scrims')
  await host.getByRole('tab', { name: 'Post your time' }).click()
  // The last free block is days away, so the test works at any hour.
  await host
    .getByRole('button', { name: /^Place \d-map block/ })
    .last()
    .click()
  await host.getByRole('button', { name: 'Post 1 window' }).click()
  await expect(host.getByText('Waiting for offers').first()).toBeVisible()

  const guest = await signIn(browser, south.players[0]!.name)
  await open(guest, '/scrims')
  const card = guest.getByRole('article').filter({ hasText: north.name })
  await card.getByRole('button', { name: /^Review offer/ }).click()
  await card.getByRole('button', { name: 'Send offer' }).click()
  await expect(card.getByText(/^Offered .* waiting$/)).toBeVisible()
  // Changes show at once; these messages only come after the server saved them.
  await expect(guest.getByText(`Offer sent to ${north.name}`).first()).toBeVisible()

  await open(host, '/scrims')
  await host.getByRole('tab', { name: /^My scrims/ }).click()
  await host.getByRole('button', { name: `Book scrim with ${south.name}` }).click()
  await host.getByRole('dialog').getByRole('button', { name: 'Book scrim' }).click()
  await expect(host.getByLabel('Next scrim')).toContainText(south.name)
  await expect(host.getByText(`Booked with ${south.name}`).first()).toBeVisible()

  await open(guest, '/scrims')
  await guest.getByRole('tab', { name: /^My scrims/ }).click()
  await expect(guest.getByLabel('Next scrim')).toContainText(north.name)
})
