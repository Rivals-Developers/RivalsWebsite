<!-- A player's own entry in the sub finder: the days they can play, a note, and for how long. -->
<script lang="ts">
  import { untrack } from 'svelte'
  import { enhance, type SubmitFunction } from '$app/forms'
  import { leagueTime } from '#lib/meta.ts'
  import { DURATIONS, NOTE_MAX, WEEKDAYS, type Availability } from '#lib/subs.ts'

  let { mine, hasDiscord }: { mine: Availability | null; hasDiscord: boolean } = $props()

  // Starting values only: what is typed survives the reload after a save.
  let days = $state(untrack(() => mine?.days.map(String) ?? []))
  let note = $state(untrack(() => mine?.note ?? ''))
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
          text: removing ? 'You’re no longer listed.' : 'Saved. Captains can see you now.',
          bad: false,
        }
        if (removing) {
          days = []
          note = ''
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

<section class="sheet" aria-labelledby="availability-title">
  <div class="sheet-head">
    <h2 class="sheet-title" id="availability-title">Can you sub?</h2>
    <span class="sheet-note">
      {mine
        ? `You’re available until ${leagueTime(mine.availableUntil)}.`
        : 'You’re not available right now.'}
    </span>
  </div>
  <form method="POST" action="?/save" class="sheet-body form" use:enhance={submit}>
    <p class="hint">
      Captains and managers will see your name, rank, note and Discord name, and can have the bot DM
      you about a match.
    </p>
    {#if !hasDiscord}
      <p class="warn">
        Your account has no Discord linked, so the bot can’t message you. Put a way to reach you in
        the note.
      </p>
    {/if}

    <fieldset>
      <legend>Days you can play (Central time)</legend>
      <div class="days">
        {#each WEEKDAYS as label, day (day)}
          <label class="day">
            <input type="checkbox" name="days" value={String(day)} bind:group={days} />
            {label}
          </label>
        {/each}
      </div>
    </fieldset>

    <div class="row">
      <label class="field grow">
        Note (optional)
        <input
          type="text"
          name="note"
          maxlength={NOTE_MAX}
          placeholder="Roles, agents, times"
          bind:value={note}
        />
      </label>
      <label class="field">
        Available for
        <select name="duration" bind:value={duration}>
          {#each DURATIONS as n (n)}
            <option value={String(n)}>{n} days</option>
          {/each}
        </select>
      </label>
    </div>

    <div class="actions">
      <button type="submit" class="primary" disabled={busy || days.length === 0}>
        {mine ? 'Update' : 'I can sub'}
      </button>
      {#if mine}
        <button type="submit" class="quiet" formaction="?/remove" disabled={busy}>
          Stop being available
        </button>
      {/if}
      <span class="message" class:bad={message?.bad} aria-live="polite">{message?.text ?? ''}</span>
    </div>
  </form>
</section>
