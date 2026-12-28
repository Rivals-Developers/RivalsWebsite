<!-- An unsigned player's own listing: the days, start times and roles they can play, and for how long. -->
<script lang="ts">
  import { untrack } from 'svelte'
  import { fromAction } from 'svelte/attachments'
  import { enhance, type SubmitFunction } from '$app/forms'
  import RoleIcon from '#lib/components/icons/RoleIcon.svelte'
  import { leagueTime } from '#lib/meta.ts'
  import {
    DURATIONS,
    hourLabel,
    ROLES,
    START_HOURS,
    WEEKDAYS,
    type Availability,
    type Role,
  } from '#lib/subs.ts'

  let { mine, hasDiscord }: { mine: Availability | null; hasDiscord: boolean } = $props()

  // Starting values only: what is typed survives the reload after a save.
  let days = $state(untrack(() => mine?.days.map(String) ?? []))
  let roles = $state<Role[]>(untrack(() => mine?.roles ?? []))
  let earliest = $state(untrack(() => String(mine?.earliestStart ?? '')))
  let latest = $state(untrack(() => String(mine?.latestStart ?? '')))
  let duration = $state('14')
  let busy = $state(false)
  let message = $state<{ text: string; bad: boolean } | null>(null)

  const submit: SubmitFunction = ({ action }) => {
    busy = true
    message = null
    const removing = action.search === '?/remove'
    return async ({ result, update }) => {
      if (result.type === 'success') {
        message = {
          text: removing ? 'You’re no longer listed.' : 'Saved. Teams can find you now.',
          bad: false,
        }
        if (removing) {
          days = []
          roles = []
          earliest = ''
          latest = ''
        }
        await update({ reset: false })
      } else {
        message = {
          text:
            result.type === 'failure'
              ? String(result.data?.error ?? 'That didn’t save. Try again.')
              : result.type === 'error'
                ? (result.error?.message ?? 'That didn’t save. Try again.')
                : 'That didn’t save. Try again.',
          bad: true,
        }
      }
      busy = false
    }
  }
</script>

<section class="me" aria-labelledby="availability-title">
  <div class="bench-head">
    <h2 id="availability-title">Looking for a team?</h2>
    <span class="dim">
      {mine
        ? `You’re listed until ${leagueTime(mine.availableUntil)}.`
        : 'You’re not listed right now.'}
    </span>
  </div>
  <form method="POST" action="?/save" class="form" {@attach fromAction(enhance, () => submit)}>
    <p class="hint">
      Teams sign a substitute who stays on their roster. Captains and managers will see your name,
      rank, stats, roles, times and Discord name, and can have the bot DM you if they want to sign
      you. You drop off the list once you’re on a team.
    </p>
    {#if !hasDiscord}
      <p class="warn">
        Your account has no Discord linked, so the bot can’t message you. Captains will only see
        your name and Riot ID.
      </p>
    {/if}

    <fieldset>
      <legend>Roles you’re comfortable playing</legend>
      <div class="tiles">
        {#each ROLES as role (role)}
          <label class="toggle tile">
            <input type="checkbox" name="roles" value={role} bind:group={roles} />
            <RoleIcon {role} size={30} />
            {role}
          </label>
        {/each}
      </div>
      <p class="hint">Pick Flex if you can fill any role.</p>
    </fieldset>

    <fieldset>
      <legend>Days you can usually play (Central time)</legend>
      <div class="toggles week">
        {#each WEEKDAYS as label, day (day)}
          <label class="toggle">
            <input type="checkbox" name="days" value={String(day)} bind:group={days} />
            {label}
          </label>
        {/each}
      </div>
    </fieldset>

    <div class="row">
      <label class="field">
        Earliest match start
        <select name="earliest_start" bind:value={earliest}>
          <option value="">Any time</option>
          {#each START_HOURS as hour (hour)}
            <option value={String(hour)}>{hourLabel(hour)}</option>
          {/each}
        </select>
      </label>
      <label class="field">
        Latest match start
        <select name="latest_start" bind:value={latest}>
          <option value="">Any time</option>
          {#each START_HOURS as hour (hour)}
            <option value={String(hour)}>{hourLabel(hour)}</option>
          {/each}
        </select>
      </label>
      <label class="field">
        Keep me listed for
        <select name="duration" bind:value={duration}>
          {#each DURATIONS as n (n)}
            <option value={String(n)}>{n} days</option>
          {/each}
        </select>
      </label>
    </div>

    <div class="actions">
      <button type="submit" class="primary go" disabled={busy || !days.length || !roles.length}>
        {mine ? 'Update' : 'List me'}
      </button>
      {#if mine}
        <button type="submit" class="quiet" formaction="?/remove" disabled={busy}>
          Take me off the list
        </button>
      {/if}
      <span class={['message', { bad: message?.bad }]} aria-live="polite"
        >{message?.text ?? ''}</span
      >
    </div>
  </form>
</section>
