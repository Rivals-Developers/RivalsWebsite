import type { RollingPayload } from '#lib/rolling-pickems.ts'

/** The viewer's own picks, shared by every display on the page. Each tap saves on its own. */
export class RollingPicks {
  mine = $state.raw<RollingPayload>({ picks: {}, pickedAt: {} })
  message = $state<{ text: string; bad: boolean } | null>(null)
  #saving = $state(0)
  #seasonId: string
  /** Saves go one after another, so the last tap is always the one that sticks. */
  #queue: Promise<void> = Promise.resolve()

  constructor(seasonId: string, mine: RollingPayload) {
    this.#seasonId = seasonId
    this.mine = mine
  }

  get saving() {
    return this.#saving > 0
  }

  /** Pick a team, or clear the pick with null. */
  choose(key: string, next: string | null) {
    const before = this.mine.picks[key] ?? null
    this.#set(key, next)
    this.message = null
    this.#saving += 1
    this.#queue = this.#queue.then(async () => {
      try {
        const response = await fetch(`/api/pickems/${this.#seasonId}/picks`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ slotKey: key, teamId: next }),
        })
        const result = await response.json().catch(() => ({}))
        if (!response.ok) throw new Error(result.message || 'Your pick was not saved. Try again.')
        this.message = { text: 'Saved', bad: false }
      } catch (err) {
        // Put the old pick back, unless it was changed again since.
        if ((this.mine.picks[key] ?? null) === next) this.#set(key, before)
        const text = err instanceof Error ? err.message : 'Your pick was not saved. Try again.'
        this.message = { text, bad: true }
      } finally {
        this.#saving -= 1
      }
    })
  }

  #set(key: string, teamId: string | null) {
    const picks = { ...this.mine.picks }
    const pickedAt = { ...this.mine.pickedAt }
    if (teamId) {
      picks[key] = teamId
      // eslint-disable-next-line svelte/prefer-svelte-reactivity -- only read once, as a string
      pickedAt[key] = new Date().toISOString()
    } else {
      delete picks[key]
      delete pickedAt[key]
    }
    this.mine = { picks, pickedAt }
  }
}
