import { describe, expect, it } from 'vitest'
import { render } from 'vitest-browser-svelte'
import appHtml from '../../app.html?raw'
import MatchCard from './MatchCard.svelte'

describe('MatchCard', () => {
  it('loads logos lazily, and the match itself only on a press', async () => {
    const team = (id: string) => ({ id, name: id, tag: null, logo_url: `data:image/png;,${id}` })
    const { container } = await render(MatchCard, {
      match: {
        id: 'm1',
        status: 'completed',
        best_of: 3,
        scheduled_at: '2026-01-01T00:00:00Z',
        team_a_score: 2,
        team_b_score: 0,
        team_a: team('a'),
        team_b: team('b'),
      },
    })
    const logos = [...container.querySelectorAll('img')]
    expect(logos.map((img) => img.loading)).toEqual(['lazy', 'lazy'])
    // The whole page sets this, and the card must not override it.
    const { body } = new DOMParser().parseFromString(appHtml, 'text/html')
    expect(body.dataset.sveltekitPreloadData).toBe('tap')
    expect(container.querySelector('[data-sveltekit-preload-data]')).toBeNull()
  })
})
