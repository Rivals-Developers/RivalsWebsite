<script lang="ts">
  import { resolve } from '$app/paths'
  import type { MatchPreview } from '$lib/server/matches/preview'
  import { formatMatchDay } from '$lib/format/match-time'
  import { agentIconUrl } from '$lib/icons'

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
          <div class="team-bar team-bar-{key}">
            {#if logo}<img src={logo} alt="" />{/if}
            <h3 class="team-bar-name">{name}</h3>
            {#if team.form.length > 0}
              <span class="form" role="group" aria-label="Recent results, latest first">
                {#each team.form as result (result.matchId)}
                  {@const text = `${result.won ? 'Won' : 'Lost'} ${result.score} vs ${result.opponent}`}
                  <a
                    href={resolve(`/matches/${result.matchId}`)}
                    class="pip"
                    class:pip-win={result.won}
                    title={text}
                    aria-label={text}>{result.won ? 'W' : 'L'}</a
                  >
                {/each}
              </span>
            {/if}
          </div>

          <dl class="records">
            <div>
              <dt>Series</dt>
              <dd>{record(team.series)}</dd>
            </div>
            <div>
              <dt>Maps</dt>
              <dd>{record(team.maps)}</dd>
            </div>
          </dl>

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
                        ><a class="player" href={resolve(`/players/${p.profileId}`)}>{p.name}</a
                        ></td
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
      <h3 class="label" id="preview-maps">Map records</h3>
      <ul class="maps" aria-labelledby="preview-maps">
        {#each preview.maps as m (m.map)}
          <li class="map">
            {#if m.art}<img class="map-art" src={m.art} alt="" loading="lazy" />{/if}
            <span class="map-name">{m.map}</span>
            <span class="map-row">
              {#each sides as { key, name, logo } (key)}
                {@const own = m[key]}
                {@const other = m[key === 'a' ? 'b' : 'a']}
                <span class="map-side map-side-{key}" class:lead={rate(own) > rate(other)}>
                  {#if logo}<img src={logo} alt="" />{/if}
                  <span class="sr-only">{name}</span>
                  {record(own)}
                </span>
              {/each}
            </span>
          </li>
        {/each}
      </ul>
    {/if}

    <h3 class="label">Earlier meetings</h3>
    {#if preview.meetings.length > 0}
      <ul class="meetings">
        {#each preview.meetings as m (m.matchId)}
          <li>
            <a href={resolve(`/matches/${m.matchId}`)}>
              <span class:winner={m.scoreA > m.scoreB}>{teamAName}</span>
              <b>{m.scoreA}–{m.scoreB}</b>
              <span class:winner={m.scoreB > m.scoreA}>{teamBName}</span>
            </a>
            {#if m.scheduledAt}<span class="muted">{formatMatchDay(m.scheduledAt)}</span>{/if}
          </li>
        {/each}
      </ul>
    {:else}
      <p class="muted">First meeting this season.</p>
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
    gap: 0.25rem;
    margin-left: auto;
  }

  .pip {
    display: grid;
    place-items: center;
    width: 1.5rem;
    height: 1.5rem;
    border-radius: 0.25rem;
    background: var(--bad-soft);
    color: var(--bad-text);
    font-size: 0.6875rem;
    font-weight: 700;
    text-decoration: none;
  }

  .pip-win {
    background: rgba(74, 222, 128, 0.16);
    color: var(--good);
  }

  .records {
    display: flex;
    gap: 2rem;
    padding: 0.75rem 0.625rem 0.5rem;
  }

  .label,
  dt,
  th {
    font-size: 0.65625rem;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: rgba(255, 255, 255, 0.62);
  }

  dd {
    font-size: 1.5rem;
    font-weight: 800;
    line-height: 1.2;
    font-variant-numeric: tabular-nums;
    color: var(--text);
  }

  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 0.8125rem;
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
    gap: 0.1875rem;
  }

  .agents img {
    width: 1.375rem;
    height: 1.375rem;
    border-radius: 0.3125rem;
    object-fit: contain;
    background: rgba(255, 255, 255, 0.06);
  }

  .label {
    margin: 1.5rem 0 0.5rem;
  }

  .maps {
    display: flex;
    flex-wrap: wrap;
    gap: 0.375rem;
  }

  .map {
    position: relative;
    isolation: isolate;
    overflow: hidden;
    flex: 1 1 7rem;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    min-height: 5.5rem;
    border-radius: 0.375rem;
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
    font-size: 0.9375rem;
    font-weight: 700;
    color: var(--text);
  }

  .map-row {
    display: grid;
    grid-template-columns: 1fr 1fr;
  }

  .map-side {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 0.375rem;
    padding: 0.375rem 0.25rem;
    border-top: 2px solid rgba(147, 197, 253, 0.65);
    background: rgba(20, 9, 36, 0.6);
    font-size: 0.8125rem;
    font-variant-numeric: tabular-nums;
    color: rgba(255, 255, 255, 0.78);
  }

  .map-side-b {
    border-top-color: rgba(252, 165, 165, 0.6);
  }

  .map-side img {
    width: 1rem;
    height: 1rem;
    object-fit: contain;
  }

  .lead {
    font-weight: 800;
    color: var(--good);
  }

  @media (max-width: 640px) {
    :is(th, td) {
      padding-inline: 0.3125rem;
    }

    th {
      letter-spacing: 0.02em;
    }
  }

  .meetings li {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    gap: 0.25rem 1rem;
    padding: 0.5rem 0.625rem;
    border-bottom: 1px solid rgba(255, 255, 255, 0.05);
    font-size: 0.875rem;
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
    font-size: 0.875rem;
    color: rgba(255, 255, 255, 0.62);
  }
</style>
