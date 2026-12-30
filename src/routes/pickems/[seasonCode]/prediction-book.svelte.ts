import type { Pool, Prediction } from '#lib/predictions.ts'

/** The viewer's own predictions, and the pools as last heard from the server. */
export class PredictionBook {
  mine = $state.raw<Prediction[]>([])
  pools = $state.raw<Record<string, Pool>>({})
  message = $state<{ text: string; bad: boolean } | null>(null)
  saving = $state(false)
  #seasonId: string

  constructor(seasonId: string, mine: Prediction[], pools: Record<string, Pool>) {
    this.#seasonId = seasonId
    this.mine = mine
    this.pools = pools
  }

  on(slotKey: string): Prediction | null {
    return this.mine.find((p) => p.slotKey === slotKey) ?? null
  }

  /** Put points on a team, or take them back with a null team. True once saved. */
  async save(slotKey: string, teamId: string | null, points: number): Promise<boolean> {
    if (this.saving) return false
    this.saving = true
    this.message = null
    try {
      const response = await fetch(`/api/pickems/${this.#seasonId}/predictions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ slotKey, teamId, points }),
      })
      const result = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(result.message)
      const { prediction, pool } = result as { prediction: Prediction | null; pool: Pool }
      const others = this.mine.filter((p) => p.slotKey !== slotKey)
      this.mine = prediction ? [...others, prediction] : others
      this.pools = { ...this.pools, [slotKey]: pool }
      this.message = { text: prediction ? 'Saved' : 'Points taken back', bad: false }
      return true
    } catch (err) {
      const text = (err instanceof Error && err.message) || 'That was not saved. Try again.'
      this.message = { text, bad: true }
      return false
    } finally {
      this.saving = false
    }
  }
}
