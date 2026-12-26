import type { Action } from 'svelte/action'

/**
 * Marks a sideways-scrolling strip with `data-fade="start|end|both"` while it
 * has hidden content on that side, so CSS can fade the edge and show there is
 * more to scroll to. See `[data-fade]` in routes/layout.css.
 */
export const scrollFade: Action<HTMLElement> = (node) => {
  function update() {
    const max = node.scrollWidth - node.clientWidth
    const atStart = node.scrollLeft <= 1
    const atEnd = node.scrollLeft >= max - 1
    const fade = max <= 1 ? undefined : atStart ? 'end' : atEnd ? 'start' : 'both'
    // Runs on every scroll frame, and even writing the same value restyles the strip.
    if (fade === node.dataset.fade) return
    if (fade) node.dataset.fade = fade
    else delete node.dataset.fade
  }

  update()
  node.addEventListener('scroll', update, { passive: true })
  const observer = new ResizeObserver(update)
  observer.observe(node)

  return {
    destroy() {
      node.removeEventListener('scroll', update)
      observer.disconnect()
    },
  }
}
