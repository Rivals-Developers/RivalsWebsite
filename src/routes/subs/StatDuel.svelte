<!-- The player being covered for against the sub, stat by stat. With nobody picked, just the sub's numbers. -->
<script lang="ts">
  import { agentIconUrl, rankIconUrlByKey } from '#lib/icons.ts'
  import { rankImageKey, rankLabel } from '#lib/ranks/ranks.ts'
  import type { PlayerFacts, PlayerStats } from '#lib/subs-fit.ts'

  let { out, sub, rated }: { out: PlayerFacts | undefined; sub: PlayerFacts; rated: boolean } =
    $props()

  type Row = { label: string; a: number | null; b: number | null; max: number; digits: number }
  /** `max` is the least a full bar stands for, so two low numbers don't look high. */
  const row = (
    label: string,
    max: number,
    digits: number,
    of: (p: PlayerFacts) => number | null | undefined
  ): Row => {
    const a = (out && of(out)) ?? null
    const b = of(sub) ?? null
    return { label, a, b, digits, max: Math.max(max, a ?? 0, b ?? 0) }
  }
  const statRows = (of: (p: PlayerFacts) => PlayerStats | null) => [
    row('ACS', 300, 0, (p) => of(p)?.acs),
    row('K/D', 1.5, 2, (p) => of(p)?.kd),
    row('Maps', 10, 0, (p) => of(p)?.maps ?? 0),
  ]
  const groups = $derived([
    ...(rated ? [{ title: '', rows: [row('Rating', 26, 2, (p) => p.rating)] }] : []),
    ...(out?.season || sub.season
      ? [{ title: 'This season', rows: statRows((p) => p.season) }]
      : []),
    ...(out?.allTime || sub.allTime
      ? [{ title: 'All time', rows: statRows((p) => p.allTime) }]
      : []),
  ])
  const noStats = $derived(!groups.some((group) => group.title))
  const fmt = (n: number | null, digits: number) => n?.toFixed(digits) ?? '—'
  const share = (n: number | null, max: number) => `${(n ?? 0) / max} 1`
  /** The better number stands out; a tie, or nothing to compare with, marks neither. */
  const wins = (mine: number | null, theirs: number | null) =>
    mine !== null && theirs !== null && mine > theirs
</script>

<div>
  <table class={['duel', { solo: !out }]}>
    <caption>{out ? `${out.name} and ${sub.name} compared` : `${sub.name}’s stats`}</caption>
    {#if !out}<colgroup><col class="labels" /><col /></colgroup>{/if}
    <thead>
      <tr>
        {#if out}<th scope="col">{@render who(out, 'Your player')}</th>{/if}
        {#if out}<td></td>{/if}
        <th scope="col" colspan={out ? 1 : 2}>{@render who(sub, out ? 'Sub' : '')}</th>
      </tr>
    </thead>
    {#each groups as group (group.title)}
      <tbody>
        {#if group.title}
          <tr><th scope="rowgroup" colspan={out ? 3 : 2} class="group">{group.title}</th></tr>
        {/if}
        {#each group.rows as { label, a, b, max, digits } (label)}
          <tr>
            {#if out}
              <td class={['side a', { wins: wins(a, b) }]}>
                <div>
                  <span class="num">{fmt(a, digits)}</span>
                  <span class="meter"><i style:scale={share(a, max)}></i></span>
                </div>
              </td>
            {/if}
            <th scope="row">{label}</th>
            <td class={['side b', { wins: wins(b, a) }]}>
              <div>
                <span class="meter"><i style:scale={share(b, max)}></i></span>
                <span class="num">{fmt(b, digits)}</span>
              </div>
            </td>
          </tr>
        {/each}
      </tbody>
    {/each}
  </table>
  {#if noStats}<p class="dim no-stats">No league stats</p>{/if}
</div>

{#snippet who(player: PlayerFacts, side: string)}
  {const rankIcon = $derived(rankIconUrlByKey(rankImageKey(player.rank)))}
  <span class="who">
    {#if side}<span class="dim">{side}</span>{/if}
    <span class={side ? 'who-name' : 'sr-only'}>{player.name}</span>
    <span class="rank">
      {#if rankIcon}<img src={rankIcon} alt="" width="22" height="22" />{/if}
      {rankLabel(player.rank) ?? 'No rank on file'}
    </span>
    {#if player.peakRank}<span class="dim">Peak {rankLabel(player.peakRank)}</span>{/if}
    {#if player.oldRank}<span class="dim">From an earlier season</span>{/if}
    {#if rated && player.estimated}<span class="dim">Rating is an estimate</span>{/if}
    {#if player.agents.length}
      <span class="agents">
        {#each player.agents as agent (agent)}
          {const icon = $derived(agentIconUrl(agent))}
          {#if icon}
            <img loading="lazy" src={icon} alt={agent} title={agent} width="28" height="28" />
          {:else}
            <span class="dim">{agent}</span>
          {/if}
        {/each}
      </span>
    {/if}
  </span>
{/snippet}
