import { afterEach, describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-svelte'
import StageSwitch from './StageSwitch.svelte'

const original = window.location.href
afterEach(() => window.history.replaceState(window.history.state, '', original))

describe('StageSwitch', () => {
  it('offers the given stages, marks the active one and keeps the choice in the URL', async () => {
    const onSelect = vi.fn()
    const screen = await render(StageSwitch, {
      stages: ['swiss-1-4', 'lcq', 'playoffs'],
      active: 'lcq',
      onSelect,
    })
    const labels = [...screen.container.querySelectorAll('button')].map((b) => b.textContent)
    expect(labels).toEqual(['1-4 Swiss', 'LCQ', 'Playoffs'])
    await expect
      .element(screen.getByRole('button', { name: 'LCQ' }))
      .toHaveAttribute('aria-pressed', 'true')

    await screen.getByRole('button', { name: 'Playoffs' }).click()
    expect(onSelect).toHaveBeenCalledWith('playoffs')
    expect(new URL(window.location.href).searchParams.get('stage')).toBe('playoffs')
  })

  it('is not drawn for a single stage', async () => {
    const { container } = await render(StageSwitch, {
      stages: ['playoffs'],
      active: 'playoffs',
      onSelect: vi.fn(),
    })
    expect(container.querySelector('button')).toBeNull()
  })
})
