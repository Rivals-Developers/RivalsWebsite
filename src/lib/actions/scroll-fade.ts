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
    if (max <= 1) delete node.dataset.fade
    else if (atStart) node.dataset.fade = 'end'
    else if (atEnd) node.dataset.fade = 'start'
    else node.dataset.fade = 'both'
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
