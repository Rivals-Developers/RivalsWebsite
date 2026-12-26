import { page } from 'vitest/browser'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-svelte'
import '../../layout.css'
import Page from './+page.svelte'

vi.mock('$app/navigation', () => ({ goto: vi.fn(), replaceState: vi.fn() }))

const ALICE = { id: 'alice', name: 'Alice' }
const BOB = { id: 'bob', name: 'Bob' }

const article = {
  id: 'article-1',
  slug: 'recap',
  title: 'Recap',
  summary: '',
  body: '',
  coverUrl: null,
  coverThumbUrl: null,
  coverImagePath: null,
  pinned: false,
  status: 'draft',
  publishedAt: null,
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
  author: ALICE,
}

const adminData = { article, isAdmin: true, viewerProfileId: ALICE.id, authors: [ALICE, BOB] }

const fetchMock = vi.fn()
const sentBody = () => JSON.parse(fetchMock.mock.calls[0]![1].body)

beforeEach(async () => {
  await page.viewport(1280, 900)
  fetchMock.mockReset()
  fetchMock.mockImplementation(async () => Response.json({ article: { ...article, author: BOB } }))
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => vi.unstubAllGlobals())

describe('/write/[id] author', () => {
  for (const [name, width] of [
    ['desktop', 1280],
    ['mobile', 375],
  ] as const) {
    it(`lets an admin search for and save another author (${name})`, async () => {
      await page.viewport(width, 800)
      await render(Page, { data: adminData } as never)

      await page.getByRole('button', { name: 'Alice' }).click()
      await page.getByLabelText('Search options').fill('bo')
      await page.getByRole('option', { name: 'Bob' }).click()
      await page.getByRole('button', { name: 'Save draft' }).click()

      await expect.element(page.getByText('Draft saved.')).toBeInTheDocument()
      expect(sentBody().authorProfileId).toBe('bob')
      await expect.element(page.getByRole('button', { name: 'Bob' })).toBeInTheDocument()
    })
  }

  it('credits a new article to the admin writing it unless they choose someone', async () => {
    await render(Page, { data: { ...adminData, article: null } } as never)
    await expect.element(page.getByRole('button', { name: 'Alice' })).toBeInTheDocument()
  })

  it('hides the choice from writers', async () => {
    await render(Page, { data: { ...adminData, isAdmin: false, authors: [] } } as never)
    await expect.element(page.getByRole('button', { name: 'Save draft' })).toBeInTheDocument()
    await expect.element(page.getByText('Author', { exact: true })).not.toBeInTheDocument()

    await page.getByRole('textbox', { name: 'Title' }).fill('New title')
    await page.getByRole('button', { name: 'Save draft' }).click()
    await expect.element(page.getByText('Draft saved.')).toBeInTheDocument()
    expect(sentBody()).not.toHaveProperty('authorProfileId')
  })
})
