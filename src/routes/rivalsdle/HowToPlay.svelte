<!-- The rules. The examples are fixed, so they can never give away today's answer. -->
<script lang="ts">
  import type { Mark } from '#lib/rivalsdle.ts'
  import Tile from './Tile.svelte'

  const example = {
    team: null,
    agent: 'Jett',
    rank: 'Diamond 2',
    season: null,
    acs: 240,
    finish: null,
  }
  const EXAMPLES: { clue: number; mark: Mark; title: string; text: string }[] = [
    {
      clue: 1,
      mark: { result: 'match', direction: 0 },
      title: 'Green is a match.',
      text: 'Jett is the answer’s top agent too.',
    },
    {
      clue: 2,
      mark: { result: 'close', direction: 1 },
      title: 'Yellow is close.',
      text: 'The arrow points up, so the answer’s peak rank is higher.',
    },
    {
      clue: 4,
      mark: { result: 'miss', direction: -1 },
      title: 'Dark is not a match.',
      text: 'The arrow points down, so the answer’s ACS is lower.',
    },
  ]
  const CLOSE = [
    ['Team', 'They’ve been teammates'],
    ['Top agent', 'In the answer’s top three'],
    ['Peak rank', 'Same rank, different tier'],
    ['First season', 'One season apart'],
    ['Career ACS', 'Within 15 (within 5 is green)'],
    ['Best finish', 'One step apart'],
  ]
</script>

<p>
  Guess the Rivals player in six tries. After each guess, the tiles show how that player compares
  with the answer.
</p>
<div class="examples">
  {#each EXAMPLES as { clue, mark, title, text } (clue)}
    <Tile {clue} player={example} {mark} />
    <p><strong>{title}</strong> {text}</p>
  {/each}
</div>
<h3>What counts as close</h3>
<dl>
  {#each CLOSE as [clue, rule] (clue)}
    <dt>{clue}</dt>
    <dd>{rule}</dd>
  {/each}
</dl>
<p class="notes">
  A dashed tile means the site doesn’t have that stat for one of the players. Everyone gets the same
  player, and there’s a new one every day at midnight Central.
</p>

<style>
  .examples {
    display: grid;
    grid-template-columns: 4rem 1fr;
    gap: var(--sp-sm) var(--sp-md);
    align-items: center;
    margin-top: 1rem;
  }
  strong,
  dt {
    color: var(--title);
    font-weight: 600;
  }
  dl {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: var(--sp-xs) var(--sp-md);
  }
  .notes {
    margin-top: 1rem;
  }
</style>
