import { expect, test, type Page } from '@playwright/test'
import { admin, IMPORT_NAME, north, south } from './league'
import { open, signIn } from './session'

test.describe.configure({ mode: 'serial' })

let boss: Page
let matchPath: string
let matchId: string

test.beforeAll(async ({ browser }) => {
  boss = await signIn(browser, admin.name)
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
  matchId = (await res.json()).match.id
  matchPath = `/matches/${matchId}`
})

const coin = (page: Page) => page.getByText(/acts first$|to choose who acts first/).first()

test('both captains ready up and take the map veto to the end', async ({ browser }) => {
  const captains = [
    await signIn(browser, north.players[0]!.name),
    await signIn(browser, south.players[0]!.name),
  ]
  for (const page of captains) {
    await open(page, matchPath)
    await page.getByRole('button', { name: 'Ready up' }).click()
    await expect(page.getByRole('button', { name: 'Unready' }).or(coin(page)).first()).toBeVisible()
  }

  // The coin decides who goes first, so each step belongs to whichever captain has the button.
  const either = (find: (page: Page) => ReturnType<Page['locator']>) => async () => {
    for (const page of captains) if (await find(page).first().isVisible()) return page
    throw new Error('Neither captain can act yet')
  }
  const turn = async (find: (page: Page) => ReturnType<Page['locator']>) => {
    let page!: Page
    await expect(async () => void (page = await either(find)())).toPass()
    return page
  }

  const first = await turn((p) => p.getByRole('button', { name: /acts first$/ }))
  await first
    .getByRole('button', { name: /acts first$/ })
    .first()
    .click()

  const choice = (p: Page) => p.getByRole('region', { name: 'Your choice' })
  const locked = (p: Page) => p.getByText('Maps locked.').first()
  // Best of 3 from seven maps: four bans, two picks and a side for each of the three maps.
  for (let step = 1; step <= 9; step++) {
    const page = await turn(choice)
    const side = choice(page).getByRole('group', { name: 'Starting side' })
    if (await side.isVisible()) {
      await side.getByRole('button').first().click()
      await side.getByRole('button', { name: /^Start on/ }).click()
    } else {
      await page
        .getByRole('list', { name: 'Map pool' })
        .getByRole('button')
        .filter({ hasNotText: /Banned|Picked|Decider/ })
        .first()
        .click()
      await choice(page)
        .getByRole('button', { name: /^(Ban|Pick) / })
        .click()
      await choice(page)
        .getByRole('button', { name: /^Confirm/ })
        .click()
    }
    // Saved once this captain's buttons are gone or ask for something else.
    await expect(
      choice(page).getByRole('button', { name: /^(Confirm|Start on|Saving)/ })
    ).toHaveCount(0)
  }
  for (const page of captains) await expect(locked(page)).toBeAttached()
})

test('an admin imports the result, and deleting the match takes it back', async ({ page }) => {
  const rows = [north, south].flatMap((team, t) =>
    team.players.map((p, i) => ({
      player_name: p.name,
      profile_id: p.id,
      side: t ? 'b' : 'a',
      agents: 'Jett',
      acs: 200 + i,
      kills: 15,
      deaths: 14,
      assists: 5,
      kd: 1.07,
      adr: 140,
      kast_pct: 70,
      hs_pct: 25,
    }))
  )
  const map = (mapName: string, a: number, b: number) => ({
    mapName,
    scheduledAt: new Date().toISOString(),
    teamAName: north.name,
    teamBName: south.name,
    teamARounds: a,
    teamBRounds: b,
    playerRows: rows,
  })
  const imported = await boss.request.post('/api/admin/matches/import', {
    data: {
      targetMatchId: matchId,
      displayName: IMPORT_NAME,
      stage: 'regular',
      maps: [map('Ascent', 13, 7), map('Bind', 13, 11)],
    },
  })
  expect(imported.ok(), await imported.text()).toBe(true)

  await open(page, matchPath)
  await expect(page.getByText(north.players[4]!.name).first()).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Match preview' })).toHaveCount(0)
  await expect(page.locator('main')).toContainText('13')

  const removed = await boss.request.delete(`/api/admin/matches/${matchId}`)
  expect(removed.ok(), await removed.text()).toBe(true)
  expect((await page.goto(matchPath))!.status()).toBe(404)
})
