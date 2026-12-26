<!-- Who's out, who else is playing, and where the five stand against each team limit. -->
<script lang="ts">
  import { missingPick, type Lineup, type RosterPlayer } from '#lib/subs-fit.ts'
  import { checkLineup, MIN_TEAM_PLAYERS, type TeamLimits } from '#lib/team-balance.ts'

  let {
    roster,
    lineup,
    limits,
    outId = $bindable(),
    playingIds = $bindable(),
    onpick,
  }: {
    roster: RosterPlayer[]
    lineup: Lineup
    limits: TeamLimits
    outId: string
    playingIds: string[]
    onpick: () => void
  } = $props()

  const OTHERS = MIN_TEAM_PLAYERS - 1
  const out = $derived(roster.find((p) => p.id === outId))
  const rest = $derived(roster.filter((p) => p.id !== outId))
  /** Past five on the roster, the captain also says which four play. */
  const mustPick = $derived(!!out && rest.length > OTHERS)
  const five = $derived(lineup.status === 'ready' && out ? [...lineup.others, out] : null)
  const unrated = $derived((five ?? []).filter((p) => p.rating === null))
  const check = $derived(
    five && !unrated.length
      ? checkLineup(
          five.map((p) => ({ ...p, rating: p.rating! })),
          limits
        )
      : null
  )
  const fmt = (n: number) => n.toFixed(2)
  const rating = (p: RosterPlayer) => (p.rating === null ? 'no rating' : fmt(p.rating))
</script>

<div class="lineup">
  {#if lineup.status === 'short'}
    <p class="warn">
      Your roster has fewer than {MIN_TEAM_PLAYERS} players, so the fit can’t be checked. Tell an admin.
    </p>
  {:else}
    <div class="row">
      <label class="field">
        Who’s out
        <select
          bind:value={outId}
          onchange={() => {
            playingIds = playingIds.filter((id) => id !== outId)
            onpick()
          }}
        >
          <option value="">Pick a player</option>
          {#each roster as p (p.id)}<option value={p.id}>{p.name} ({rating(p)})</option>{/each}
        </select>
      </label>
      {#if mustPick}
        <fieldset>
          <legend>Who’s playing ({playingIds.length} of {OTHERS})</legend>
          <div class="days">
            {#each rest as p (p.id)}
              <label class="day">
                <input
                  type="checkbox"
                  value={p.id}
                  bind:group={playingIds}
                  onchange={onpick}
                  disabled={playingIds.length >= OTHERS && !playingIds.includes(p.id)}
                />
                {p.name}
              </label>
            {/each}
          </div>
        </fieldset>
      {/if}
    </div>
    {#if check}
      <dl class="limits" aria-label="Your five with {out?.name}">
        <div class:over={check.total > limits.maxTotal || check.total < limits.minTotal}>
          <dt>Total with {out?.name}</dt>
          <dd>{fmt(check.total)} <span>of {limits.minTotal} to {limits.maxTotal}</span></dd>
        </div>
        <div class:over={check.highTotal > limits.maxHighTotal}>
          <dt>Immortal-level players</dt>
          <dd>{fmt(check.highTotal)} <span>of {limits.maxHighTotal} at most</span></dd>
        </div>
        <div class:over={check.immortals > limits.maxImmortals}>
          <dt>Peaked Immortal</dt>
          <dd>{check.immortals} <span>of {limits.maxImmortals} at most</span></dd>
        </div>
      </dl>
    {:else if unrated.length}
      <p class="warn">
        No rating for {new Intl.ListFormat('en-US').format(unrated.map((p) => p.name))}. Tell an
        admin.
      </p>
    {:else}
      <p class="hint">{missingPick(lineup, limits)}</p>
    {/if}
  {/if}
</div>
