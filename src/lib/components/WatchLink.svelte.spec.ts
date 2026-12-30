import { describe, expect, it } from 'vitest'
import { render } from 'vitest-browser-svelte'
import WatchLink from './WatchLink.svelte'

const text = (el: Element | null) => el?.textContent?.replace(/\s+/g, ' ').trim()

describe('WatchLink', () => {
  it.each([
    ['https://www.twitch.tv/rivals', 'is-twitch', 'Watch on Twitch'],
    ['https://m.youtube.com/watch?v=abc', 'is-youtube', 'Watch on YouTube'],
    ['https://youtu.be/abc', 'is-youtube', 'Watch on YouTube'],
    ['https://kick.com/rivals', null, 'Watch on kick.com'],
    ['https://nottwitch.tv/rivals', null, 'Watch on nottwitch.tv'],
  ])('brands %s by where it goes', async (url, brand, title) => {
    const { container } = await render(WatchLink, { url })
    const link = container.querySelector('a')!
    expect(link.getAttribute('href')).toBe(url)
    expect(['is-twitch', 'is-youtube'].find((c) => link.classList.contains(c)) ?? null).toBe(brand)
    expect(text(link)).toBe(title)
  })

  it('shows the channel, site and status of a stream', async () => {
    const { container } = await render(WatchLink, {
      url: 'https://twitch.tv/rivals',
      name: 'Rivals TV',
      status: 'live',
    })
    expect(text(container.querySelector('.watch-name'))).toBe('Rivals TV')
    expect(text(container.querySelector('.watch-meta'))).toBe('Twitch · live')
  })

  it('labels a VOD with its site', async () => {
    const { container } = await render(WatchLink, { url: 'https://youtu.be/abc', vod: true })
    expect(text(container.querySelector('a'))).toBe('Watch VOD YouTube')
  })
})
