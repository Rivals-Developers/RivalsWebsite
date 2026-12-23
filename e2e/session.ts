import { expect, type Browser, type Page } from '@playwright/test'

/** Open a page and wait until its scripts run; a click before that does nothing. */
export async function open(page: Page, path: string) {
  await page.goto(path, { waitUntil: 'networkidle' })
}

/** A separate browser signed in as this person, through the sandbox's own sign-in page. */
export async function signIn(browser: Browser, name: string | RegExp): Promise<Page> {
  const page = await (await browser.newContext()).newPage()
  await open(page, '/auth/dev')
  await page.getByRole('button', { name }).first().click()
  await expect(page).toHaveURL('/')
  await page.waitForLoadState('networkidle')
  return page
}
