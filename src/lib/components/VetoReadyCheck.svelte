<script lang="ts">
  import type { VetoPrep } from '#lib/matches/veto.ts'
  import type { VetoPrepCommand } from '#lib/matches/vetoCommand.ts'
  import CoinFlip from './CoinFlip.svelte'
  import type { VetoTeam } from './vetoPresentation'

  let {
    teams,
    teamId,
    isAdmin,
    busy,
    prep,
    prepCommand,
  }: {
    teams: VetoTeam[]
    teamId: string | null
    isAdmin: boolean
    busy: boolean
    prep: VetoPrep
    prepCommand: (command: VetoPrepCommand) => Promise<void>
  } = $props()
  const coinWinner = $derived(teams.find((team) => team.id === prep.coinWinnerId))
  const otherTeam = $derived(teams.find((team) => team.id !== coinWinner?.id))
</script>

{#if coinWinner}
  <CoinFlip {teams} winnerId={coinWinner.id}>
    {#if otherTeam && (isAdmin || teamId === coinWinner.id)}
      <div class="vp-admin" role="group" aria-label="{coinWinner.name} picks">
        <button
          type="button"
          class="vp-btn"
          aria-disabled={busy || undefined}
          onclick={() => prepCommand({ op: 'first', firstTeamId: coinWinner.id })}
          >{coinWinner.name} acts first</button
        >
        <button
          type="button"
          class="vp-btn"
          aria-disabled={busy || undefined}
          onclick={() => prepCommand({ op: 'first', firstTeamId: otherTeam.id })}
          >{otherTeam.name} acts first</button
        >
      </div>
    {:else}
      <p class="vp-meta">Waiting for {coinWinner.name} to choose who acts first.</p>
    {/if}
  </CoinFlip>
{:else}
  <ul class="vp-ready" aria-label="Ready check">
    {#each teams as t, i (t.id)}
      {const isReady = $derived(prep.ready.includes(t.id))}
      <li style:--team="var(--vp-t{i})">
        {#if t.logo}<img class="crest" src={t.logo} alt="" />{/if}
        <span class="vp-key-name">{t.name}</span>
        <span class={['vp-ready-state', { 'vp-ready-on': isReady }]}>
          {isReady ? 'Ready' : 'Not ready'}
        </span>
        {#if isAdmin || teamId === t.id}
          <button
            type="button"
            class="vp-btn"
            aria-disabled={busy || undefined}
            onclick={() => prepCommand({ op: 'ready', teamId: t.id, ready: !isReady })}
          >
            {isReady ? 'Unready' : teamId === t.id ? 'Ready up' : `Ready ${t.name}`}
          </button>
        {/if}
      </li>
    {/each}
  </ul>
  {#if isAdmin}
    <div class="vp-admin">
      <span class="vp-admin-label">Admin controls</span>
      <button
        type="button"
        class="vp-btn"
        aria-disabled={busy || undefined}
        onclick={() => prepCommand({ op: 'flip' })}>Flip coin and start now</button
      >
    </div>
  {/if}
{/if}

<style>
  @import './vetoControls.css';
  .vp-ready {
    display: grid;
    gap: 0.5rem;
    margin: 0.75rem 0;
    padding: 0;
    list-style: none;
  }
  .vp-ready li {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    border-left: 3px solid var(--team);
    padding-left: 0.6rem;
  }
  .vp-ready .crest {
    width: 2rem;
    height: 2rem;
  }
  .vp-ready-state {
    margin-left: auto;
    color: var(--text-muted);
  }
  .vp-ready-on {
    color: var(--good-text, var(--vp-ink));
    font-weight: 600;
  }
</style>
