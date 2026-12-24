import { page } from 'vitest/browser'
import { it, expect, vi, afterEach } from 'vitest'
import { render } from 'vitest-browser-svelte'
import ScrimChat from './ScrimChat.svelte'
import './scrims.css'

afterEach(() => vi.unstubAllGlobals())
it('reads the private thread and refreshes after a website reply', async () => {
  const messages = [
    {
      id: '1',
      author: 'Maya',
      source: 'Discord',
      text: 'Ready for Haven?',
      time: new Date().toISOString(),
    },
  ]
  const api = vi.fn(async (_url: string, init: RequestInit) => {
    if (init.method === 'POST') {
      messages.push({
        ...messages[0],
        id: '2',
        author: 'Chris',
        source: 'Website',
        text: String(init.body),
      })
      return Response.json({ sent: true, message: messages.at(-1) })
    }
    return Response.json({ messages, url: 'https://discord.com/channels/1/2' })
  })
  let stream!: { onmessage?: () => void }
  const setStream = (instance: { onmessage?: () => void }) => {
    stream = instance
  }
  const close = vi.fn()
  vi.stubGlobal(
    'EventSource',
    class {
      onmessage?: () => void
      close = close
      constructor(public url: string) {
        setStream(this)
      }
    }
  )
  vi.stubGlobal('fetch', api)
  await render(ScrimChat, { offerId: 'abc', team: 'Bravo' })
  await page.getByRole('button', { name: /Chat/ }).click()
  await expect.element(page.getByText('Ready for Haven?')).toBeVisible()
  messages.push({ ...messages[0], id: '3', text: 'Still there?' })
  expect(stream).toMatchObject({ url: '/scrims/chat/abc?live' })
  stream.onmessage?.()
  await expect.element(page.getByText('Still there?'), { timeout: 2000 }).toBeVisible()
  await page.getByRole('textbox').fill('Yes, send the lobby code.')
  await page.getByRole('button', { name: 'Send' }).click()
  await expect.element(page.getByText('Yes, send the lobby code.')).toBeVisible()
  expect(api).toHaveBeenCalledWith('/scrims/chat/abc', {
    method: 'POST',
    body: 'Yes, send the lobby code.',
  })
  await page.getByRole('button', { name: 'Close' }).click()
  expect(close).toHaveBeenCalled()
})

it('polls with the history tag and stops after access is revoked', async () => {
  const api = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json(
        { messages: [], pollMs: 2000, url: 'https://discord.com/channels/1/2' },
        { headers: { etag: '"v1"' } }
      )
    )
    .mockResolvedValueOnce(Response.json({ message: 'Chat closed' }, { status: 410 }))
  vi.stubGlobal('fetch', api)
  await render(ScrimChat, { offerId: 'offer', team: 'Alpha' })
  await page.getByRole('button', { name: /Chat/ }).last().click()
  await expect.element(page.getByText('Chat closed'), { timeout: 4500 }).toBeVisible()
  expect(api.mock.calls[1][1].headers['If-None-Match']).toBe('"v1"')
  await page.getByRole('button', { name: 'Close' }).click()
})

it.each(['button', 'typing'])('resumes after one idle minute via %s', async (method) => {
  const start = Date.now()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(start)
  try {
    const api = vi.fn(() =>
      Promise.resolve(
        Response.json({ messages: [], pollMs: 2000, url: 'https://discord.com/channels/1/2' })
      )
    )
    vi.stubGlobal('fetch', api)
    await render(ScrimChat, { offerId: 'idle', team: 'Charlie' })
    await page.getByRole('button', { name: /Chat/ }).last().click()
    await vi.waitFor(() => expect(api).toHaveBeenCalledOnce())
    clock.mockReturnValue(start + 60_000)
    const resume = page.getByRole('button', { name: 'Resume' })
    await expect.element(resume, { timeout: 4000 }).toBeVisible()
    expect(api).toHaveBeenCalledOnce()
    await expect.element(page.getByRole('status')).toMatchTextContent('Start typing or tap Resume')
    if (method === 'typing') {
      const input = page.getByRole('textbox')
      await input.fill('H')
      await expect.element(resume).not.toBeInTheDocument()
      await input.fill('Hello')
      await expect.element(input).toHaveValue('Hello')
    } else await resume.click()
    await expect.element(resume).not.toBeInTheDocument()
    expect(api).toHaveBeenCalledTimes(2)
    await page.getByRole('button', { name: 'Close' }).click()
  } finally {
    clock.mockRestore()
  }
})
