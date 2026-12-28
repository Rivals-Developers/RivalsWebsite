<!-- The five's ratings laid end to end against the range a team has to land in, and the other limits. -->
<script lang="ts">
  import type { Fit, RosterPlayer } from '#lib/subs-fit.ts'
  import type { AvailableSub } from '#lib/subs.ts'
  import { checkLineup, type TeamLimits } from '#lib/team-balance.ts'

  let {
    others,
    sub,
    fit,
    limits,
  }: {
    others: RosterPlayer[]
    sub: AvailableSub | null
    fit: Fit | null
    limits: TeamLimits
  } = $props()

  const rated = $derived([...others, ...(sub ? [sub] : [])].filter((p) => p.rating !== null))
  const check = $derived(
    checkLineup(
      rated.map((p) => ({ ...p, rating: p.rating! })),
      limits
    )
  )
  const scale = $derived(Math.max(limits.maxTotal * 1.06, check.total))
  const width = (rating: number) => `${(rating / scale) * 100}%`
</script>

<div class="rating-bar">
  <div class="track" aria-hidden="true">
    {#each others as p (p.id)}
      <span class="part" style:width={width(p.rating ?? 0)}>{p.name}</span>
    {/each}
    {#if sub?.rating != null}
      <span class="part sub {fit?.kind ?? ''}" style:width={width(sub.rating)}>{sub.name}</span>
    {/if}
    <span
      class="range"
      style:left={width(limits.minTotal)}
      style:width={width(limits.maxTotal - limits.minTotal)}
    ></span>
  </div>
  <dl class="limits">
    <div>
      <dt>Total rating</dt>
      <dd
        class={{
          over:
            sub?.rating != null && (check.total > limits.maxTotal || check.total < limits.minTotal),
        }}
      >
        {check.total.toFixed(2)} <span>needs {limits.minTotal} to {limits.maxTotal}</span>
      </dd>
    </div>
    <div>
      <dt>Immortal-level players</dt>
      <dd class={{ over: check.highTotal > limits.maxHighTotal }}>
        {check.highTotal.toFixed(2)} <span>of {limits.maxHighTotal} at most</span>
      </dd>
    </div>
    <div>
      <dt>Peaked Immortal</dt>
      <dd class={{ over: check.immortals > limits.maxImmortals }}>
        {check.immortals} <span>of {limits.maxImmortals} at most</span>
      </dd>
    </div>
  </dl>
</div>
