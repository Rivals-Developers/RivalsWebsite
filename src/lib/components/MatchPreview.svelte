<script lang="ts">
  import { resolve } from '$app/paths'
  import type { MatchPreview } from '#lib/server/matches/preview.ts'
  import { formatMatchDay } from '#lib/format/match-time.ts'
  import { agentIconUrl } from '#lib/icons.ts'
  import { teamAbbreviation } from './vetoPresentation.ts'

  interface Props {
    preview: MatchPreview
    teamAName: string
    teamBName: string
    teamALogo?: string | null
    teamBLogo?: string | null
  }

  let { preview, teamAName, teamBName, teamALogo = null, teamBLogo = null }: Props = $props()

  type Record = { won: number; lost: number }
  const record = (r: Record) => (r.won + r.lost > 0 ? `${r.won}–${r.lost}` : '—')
  const rate = (r: Record) => (r.won + r.lost > 0 ? r.won / (r.won + r.lost) : -1)

  const sides = $derived([
    { key: 'a', name: teamAName, logo: teamALogo, team: preview.a },
    { key: 'b', name: teamBName, logo: teamBLogo, team: preview.b },
  ] as const)

  const hasVetoes = $derived(preview.a.vetoes + preview.b.vetoes > 0)
  const plural = (n: number, noun: string, many = `${noun}s`) => `${n} ${n === 1 ? noun : many}`

  /** Tiles per row that keep the rows even, so no map is left alone: 7 maps in rows of 4 go 4–3. */
  const perRow = (count: number, most: number) => Math.ceil(count / Math.ceil(count / most))
</script>

<section class="sheet-section" aria-labelledby="preview-title">
  <div class="sheet-head">
    <h2 class="sheet-title" id="preview-title">Match preview</h2>
    <span class="sheet-note">This season</span>
  </div>
  <div class="sheet-body">
    <div class="sheet-pair sides">
      {#each sides as { key, name, logo, team } (key)}
        <div class="side">
          <div class="team-bar">
            {#if logo}<img src={logo} alt="" />{/if}
            <h3 class="team-bar-name">{name}</h3>
            {#if team.form.length > 0}
              <span class="form" role="group" aria-label="Recent results, latest first">
                {#each team.form as result (result.matchId)}
                  {const text = $derived(
                    `${result.won ? 'Won' : 'Lost'} ${result.score} vs ${result.opponent}`
                  )}
                  <a
                    href={resolve(`matches/${result.matchId}`)}
                    class={['pip', { 'pip-win': result.won }]}
                    title={text}
                    aria-label={text}>{result.won ? 'W' : 'L'}</a
                  >
                {/each}
              </span>
            {/if}
          </div>

          {#if team.players.length > 0}
            <div class="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Top players</th>
                    <th scope="col">Agents</th>
                    <th scope="col" title="Average combat score">ACS</th>
                    <th scope="col">KD</th>
                    <th scope="col" title="Average damage per round">ADR</th>
                    <th scope="col">Maps</th>
                  </tr>
                </thead>
                <tbody>
                  {#each team.players as p (p.profileId)}
                    <tr>
                      <td
                        ><a class="player" href={resolve(`players/${p.profileId}`)}>{p.name}</a></td
                      >
                      <td>
                        <span class="agents">
                          {#each p.agents as agent (agent)}
                            {#if agentIconUrl(agent)}
                              <img src={agentIconUrl(agent)} alt={agent} title={agent} />
                            {:else}
                              <span>{agent}</span>
                            {/if}
                          {/each}
                        </span>
                      </td>
                      <td class="strong">{p.acs.toFixed(0)}</td>
                      <td>{p.kd?.toFixed(2) ?? '—'}</td>
                      <td>{p.adr?.toFixed(0) ?? '—'}</td>
                      <td>{p.maps}</td>
                    </tr>
                  {/each}
                </tbody>
              </table>
            </div>
          {/if}
        </div>
      {/each}
    </div>

    {#if preview.maps.length > 0}
      <div class="maps-head">
        <h3 class="label" id="preview-maps">Map records{hasVetoes ? ' and vetoes' : ''}</h3>
        {#if hasVetoes}
          <span class="legend">
            <span aria-hidden="true"><b class="picks">P</b> picks <b class="bans">B</b> bans</span>
            <span
              >{teamAName}: {plural(preview.a.vetoes, 'veto', 'vetoes')}, {teamBName}: {plural(
                preview.b.vetoes,
                'veto',
                'vetoes'
              )}</span
            >
          </span>
        {/if}
      </div>
      <ul
        class="maps"
        aria-labelledby="preview-maps"
        style:--per-row={perRow(preview.maps.length, 4)}
        style:--per-row-wide={perRow(preview.maps.length, 8)}
      >
        {#each preview.maps as m (m.map)}
          <li class="map">
            {#if m.art}<img class="map-art" src={m.art} alt="" loading="lazy" />{/if}
            <span class="map-name">{m.map}</span>
            <span class="map-row">
              {#each sides as { key, name, logo } (key)}
                {const own = $derived(m[key])}
                {const other = $derived(m[key === 'a' ? 'b' : 'a'])}
                <span class={['map-side', { lead: rate(own) > rate(other) }]}>
                  <span class="map-record">
                    {#if logo}
                      <img src={logo} alt="" />
                    {:else}
                      <span aria-hidden="true">{teamAbbreviation(name)}</span>
                    {/if}
                    <span class="sr-only">{name}</span>
                    {record(own)}
                  </span>
                  {#if hasVetoes}
                    {const text = $derived(
                      `${plural(own.picks, 'pick')}, ${plural(own.bans, 'ban')}`
                    )}
                    <span class="map-veto" title={text}>
                      <span class="sr-only">{text}</span>
                      <span class={{ picks: own.picks > 0 }} aria-hidden="true">{own.picks}P</span>
                      <span class={{ bans: own.bans > 0 }} aria-hidden="true">{own.bans}B</span>
                    </span>
                  {/if}
                </span>
              {/each}
            </span>
          </li>
        {/each}
      </ul>
    {/if}

    <h3 class="label centered">Head to Head</h3>
    {#if preview.meetings.length > 0}
      <ul class="meetings">
        {#each preview.meetings as m (m.matchId)}
          <li>
            <a href={resolve(`matches/${m.matchId}`)}>
              <span class={{ winner: m.scoreA > m.scoreB }}>{teamAName}</span>
              <b>{m.scoreA}–{m.scoreB}</b>
              <span class={{ winner: m.scoreB > m.scoreA }}>{teamBName}</span>
            </a>
            {#if m.scheduledAt}<span class="muted">{formatMatchDay(m.scheduledAt)}</span>{/if}
          </li>
        {/each}
      </ul>
    {:else}
      <p class="muted centered">First meeting this season.</p>
    {/if}
  </div>
</section>

<style>
  /* Fewer columns than the match stats, so the teams fit side by side sooner. */
  .sides {
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 23rem), 1fr));
  }

  .side {
    min-width: 0;
  }

  .form {
    display: flex;
    gap: var(--sp-2xs);
    margin-left: auto;
  }

  .pip {
    display: grid;
    place-items: center;
    width: 1.5rem;
    height: 1.5rem;
    border-radius: var(--r-sm);
    background: var(--bad-soft);
    color: var(--bad-text);
    font-size: var(--fs-micro);
    font-weight: 700;
    text-decoration: none;
  }

  .pip-win {
    background: rgba(74, 222, 128, 0.16);
    color: var(--good);
  }

  .label,
  th {
    font-size: var(--fs-label);
    font-weight: 700;
    color: rgba(255, 255, 255, 0.62);
  }

  th {
    font-size: var(--fs-micro);
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }

  table {
    width: 100%;
    border-collapse: collapse;
    font-size: var(--fs-small);
    font-variant-numeric: tabular-nums;
  }

  :is(th, td) {
    padding: 0.5rem 0.625rem;
    text-align: right;
    white-space: nowrap;
  }

  :is(th, td):nth-child(-n + 2) {
    text-align: left;
  }

  th {
    border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  }

  td {
    color: rgba(255, 255, 255, 0.86);
    border-bottom: 1px solid rgba(255, 255, 255, 0.05);
  }

  tbody tr:hover {
    background: var(--row-hover);
  }

  .strong,
  .player {
    font-weight: 700;
    color: var(--text);
  }

  .player:hover,
  .meetings a:hover {
    color: var(--accent-text);
    text-decoration: underline;
  }

  .agents {
    display: flex;
    gap: var(--sp-3xs);
  }

  .agents img {
    width: 1.375rem;
    height: 1.375rem;
    border-radius: var(--r-sm);
    object-fit: contain;
    background: rgba(255, 255, 255, 0.06);
  }

  .label {
    margin: 1.5rem 0 0.5rem;
  }

  .centered {
    text-align: center;
  }

  .maps {
    --gap: 0.375rem;
    display: flex;
    flex-wrap: wrap;
    gap: var(--gap);
  }

  .map {
    container-type: inline-size;
    position: relative;
    isolation: isolate;
    overflow: hidden;
    /* A hair under an even share, so rounding can't push a tile to the next row. */
    flex: 1 1 calc((100% - (var(--per-row) - 1) * var(--gap)) / var(--per-row) - 0.5px);
    min-width: 0;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    min-height: 5.5rem;
    border-radius: var(--r-md);
    background: rgba(255, 255, 255, 0.05);
  }

  .map-art {
    position: absolute;
    inset: 0;
    z-index: -1;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }

  /* Keeps the name and records readable on bright maps. */
  .map::after {
    content: '';
    position: absolute;
    inset: 0;
    z-index: -1;
    background: linear-gradient(rgba(30, 14, 52, 0.72), rgba(30, 14, 52, 0.4));
  }

  .map-name {
    padding: 0.5rem 0.625rem;
    font-size: var(--fs-lead);
    font-weight: 700;
    color: var(--text);
  }

  .map-row {
    display: flex;
    flex-wrap: wrap;
  }

  /* A record never breaks: a side that doesn't fit its half takes a row of its own. */
  .map-side {
    flex: 1 1 50%;
    white-space: nowrap;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--sp-3xs);
    padding: 0.375rem 0.25rem;
    background: rgba(20, 9, 36, 0.6);
    font-size: var(--fs-small);
    font-variant-numeric: tabular-nums;
    color: rgba(255, 255, 255, 0.78);
  }

  .map-side img {
    width: 1rem;
    height: 1rem;
    object-fit: contain;
  }

  .map-record {
    display: flex;
    align-items: center;
    gap: var(--sp-xs);
  }

  .map-veto {
    display: flex;
    gap: var(--sp-xs);
    font-size: var(--fs-micro);
    font-weight: 600;
    color: rgba(255, 255, 255, 0.55);
  }

  .picks {
    color: var(--good);
  }

  .bans {
    color: var(--bad-text);
  }

  .maps-head {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0 var(--sp-lg);
    margin: 1.5rem 0 0.5rem;
  }

  .maps-head .label {
    margin: 0;
  }

  .legend {
    display: flex;
    flex-wrap: wrap;
    gap: 0 var(--sp-lg);
    font-size: var(--fs-label);
    color: rgba(255, 255, 255, 0.62);
  }

  .lead .map-record {
    font-weight: 700;
    color: var(--good);
  }

  @media (min-width: 900px) {
    .map {
      flex-basis: calc(
        (100% - (var(--per-row-wide) - 1) * var(--gap)) / var(--per-row-wide) - 0.5px
      );
    }
  }

  /* Stack every narrow card, so cards in a row match whichever record is longer. */
  @container (max-width: 8.5rem) {
    .map-side {
      flex-basis: 100%;
    }
  }

  @media (max-width: 640px) {
    .map-name {
      padding: 0.375rem;
      font-size: var(--fs-small);
    }

    :is(th, td) {
      padding-inline: 0.3125rem;
    }

    th {
      letter-spacing: 0.02em;
    }
  }

  /* Only as wide as its longest row, so each date sits next to its score. */
  .meetings {
    width: fit-content;
    max-width: 100%;
    margin-inline: auto;
  }

  .meetings li {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    gap: var(--sp-2xs) var(--sp-xl);
    padding: 0.5rem 0.625rem;
    border-bottom: 1px solid rgba(255, 255, 255, 0.05);
    font-size: var(--fs-body);
  }

  .meetings b {
    margin: 0 0.375rem;
    font-variant-numeric: tabular-nums;
  }

  .winner {
    font-weight: 700;
    color: var(--good);
  }

  .muted {
    font-size: var(--fs-body);
    color: rgba(255, 255, 255, 0.62);
  }
</style>
