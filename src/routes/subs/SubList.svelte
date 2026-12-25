<!-- For captains and admins: who can sub, filtered, with a button that has the bot DM them. -->
<script lang="ts">
  import { untrack } from 'svelte'
  import { SvelteSet } from 'svelte/reactivity'
  import { enhance, type SubmitFunction } from '$app/forms'
  import { resolve } from '$app/paths'
  import EmptyState from '#lib/components/EmptyState.svelte'
  import { leagueTime } from '#lib/meta.ts'
  import { rankLabel } from '#lib/ranks/ranks.ts'
  import { filterSubs, matchWeekday, RANK_TIERS, WEEKDAYS, type AvailableSub } from '#lib/subs.ts'

  type Match = { id: string; scheduledAt: string; opponentId: string; opponent: string }
  let {
    subs,
    ratingsReleased,
    matches,
    alreadyAsked,
    isCaptain,
    initialMatchId = null,
  }: {
    subs: AvailableSub[]
    ratingsReleased: boolean
    matches: Match[]
    /** `matchId:profileId` of everyone the team asked before this page loaded. */
    alreadyAsked: string[]
    isCaptain: boolean
    initialMatchId?: string | null
  } = $props()

  let matchId = $state(
    untrack(() => (matches.find((m) => m.id === initialMatchId) ?? matches[0])?.id ?? '')
  )
  let minRank = $state('')
  let maxRank = $state('')
  let maxRating = $state<number | null>(null)
  let anyDay = $state('')

  const match = $derived(matches.find((m) => m.id === matchId) ?? null)
  // Picking a match sets the day; without one it can be chosen directly.
  const day = $derived(match ? matchWeekday(match.scheduledAt) : anyDay ? Number(anyDay) : null)
  const shown = $derived(
    filterSubs(subs, {
      minRank,
      maxRank,
      maxRating: maxRating ?? null,
      day,
      opponentId: match?.opponentId ?? null,
    })
  )

  let asking = $state<string | null>(null)
  const askedNow = new SvelteSet<string>()
  let failure = $state<{ key: string; text: string } | null>(null)
  const wasAsked = (key: string) => askedNow.has(key) || alreadyAsked.includes(key)
  const keyOf = (sub: AvailableSub) => `${matchId}:${sub.profileId}`

  function ask(sub: AvailableSub): SubmitFunction {
    return () => {
      const key = keyOf(sub)
      asking = key
      failure = null
      return async ({ result }) => {
        asking = null
        if (result.type === 'success') askedNow.add(key)
        else
          failure = {
            key,
            text:
              result.type === 'failure'
                ? String(result.data?.error ?? 'That didn’t send. Try again.')
                : result.type === 'error'
                  ? (result.error?.message ?? 'That didn’t send. Try again.')
                  : 'That didn’t send. Try again.',
          }
      }
    }
  }
</script>

<section class="sheet" aria-labelledby="subs-title">
  <div class="sheet-head">
    <h2 class="sheet-title" id="subs-title">Available subs</h2>
    <span class="sheet-note" aria-live="polite">{shown.length} of {subs.length}</span>
  </div>
  <div class="sheet-body">
    <div class="row filters">
      {#if matches.length}
        <label class="field grow">
          Match
          <select bind:value={matchId}>
            {#each matches as m (m.id)}
              <option value={m.id}>vs {m.opponent}, {leagueTime(m.scheduledAt)}</option>
            {/each}
          </select>
        </label>
      {:else}
        <label class="field">
          Day
          <select bind:value={anyDay}>
            <option value="">Any day</option>
            {#each WEEKDAYS as label, n (n)}<option value={String(n)}>{label}</option>{/each}
          </select>
        </label>
      {/if}
      <label class="field">
        Lowest rank
        <select bind:value={minRank}>
          <option value="">Any</option>
          {#each RANK_TIERS as tier (tier)}<option value={tier}>{tier}</option>{/each}
        </select>
      </label>
      <label class="field">
        Highest rank
        <select bind:value={maxRank}>
          <option value="">Any</option>
          {#each RANK_TIERS as tier (tier)}<option value={tier}>{tier}</option>{/each}
        </select>
      </label>
      {#if ratingsReleased}
        <label class="field">
          Highest rating
          <input type="number" min="0" step="0.01" placeholder="Any" bind:value={maxRating} />
        </label>
      {/if}
    </div>
    {#if isCaptain && !matches.length}
      <p class="hint">
        Your team has no upcoming match with a time set, so the bot can’t message anyone yet.
      </p>
    {/if}

    {#if shown.length}
      <ul class="subs">
        {#each shown as sub (sub.profileId)}
          {@const key = keyOf(sub)}
          <li class="sub">
            <div class="who">
              <a href={resolve('/players/[id]', { id: sub.profileId })} class="name">{sub.name}</a>
              {#if sub.riotId && sub.riotId !== sub.name}<span class="dim">{sub.riotId}</span>{/if}
              <span class="dim">{sub.team ? `On ${sub.team.name}` : 'No team this season'}</span>
              {#if sub.note}<p class="note">{sub.note}</p>{/if}
            </div>
            <div class="facts">
              <span class="rank">{rankLabel(sub.rank) ?? 'No rank on file'}</span>
              {#if sub.peakRank}<span class="dim">Peak {rankLabel(sub.peakRank)}</span>{/if}
              {#if sub.oldRank}<span class="dim">From an earlier season</span>{/if}
              {#if ratingsReleased}
                <span class="dim">
                  {sub.rating === null ? 'No rating' : `Rating ${sub.rating.toFixed(2)}`}
                </span>
              {/if}
            </div>
            <div class="when">
              <span>{sub.days.map((d) => WEEKDAYS[d]).join(', ')}</span>
              {#if sub.discord}<span class="dim">Discord: {sub.discord}</span>{/if}
            </div>
            {#if match}
              <form method="POST" action="?/ask" use:enhance={ask(sub)}>
                <input type="hidden" name="profile_id" value={sub.profileId} />
                <input type="hidden" name="match_id" value={match.id} />
                <button
                  type="submit"
                  class="primary"
                  aria-label="Ask {sub.name} to sub"
                  disabled={!sub.canMessage || asking !== null || wasAsked(key)}
                >
                  {wasAsked(key) ? 'Asked' : asking === key ? 'Asking…' : 'Ask to sub'}
                </button>
              </form>
            {/if}
            {#if failure?.key === key}
              <p class="message bad row-message" role="alert">{failure.text}</p>
            {:else if askedNow.has(key)}
              <p class="message row-message" role="status">
                The bot sent {sub.name} your Discord name. They’ll message you if they can play.
              </p>
            {:else if wasAsked(key)}
              <p class="dim row-message">Your team already asked {sub.name} about this match.</p>
            {:else if match && !sub.canMessage}
              <p class="dim row-message">No Discord linked, so the bot can’t message them.</p>
            {/if}
          </li>
        {/each}
      </ul>
    {:else}
      <EmptyState
        size="sm"
        title={subs.length ? 'Nobody fits' : 'Nobody is available yet'}
        text={subs.length
          ? 'Try a wider rank or rating range, or another match.'
          : 'Ask in Discord for players to add themselves on this page.'}
      />
    {/if}
  </div>
</section>
