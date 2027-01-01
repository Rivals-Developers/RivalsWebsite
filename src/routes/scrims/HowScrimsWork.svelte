<!-- "How scrims work" button beside the page title, opening the three-step guide in a modal. -->
<script lang="ts">
  import { CircleHelp, X } from '@lucide/svelte'

  let dialog: HTMLDialogElement | undefined = $state()
</script>

<!-- .proto carries the scrim tokens and .btn styles from scrims.css. -->
<span class="proto">
  <button
    type="button"
    class="guide-open"
    aria-label="How scrims work"
    title="How scrims work"
    onclick={() => dialog?.showModal()}
  >
    <CircleHelp size={20} aria-hidden="true" />
  </button>

  <dialog
    bind:this={dialog}
    class="guide-dialog"
    aria-labelledby="scrim-guide-title"
    onclick={(e) => e.target === dialog && dialog.close()}
  >
    <div class="guide-head">
      <h2 id="scrim-guide-title">How scrims work</h2>
      <button
        type="button"
        class="btn btn-sm btn-ghost"
        aria-label="Close dialog"
        onclick={() => dialog?.close()}
      >
        <X size={16} />
      </button>
    </div>
    <ol>
      <li>
        <span class="guide-num num" aria-hidden="true">1</span>
        <div>
          <b>Post a window</b>
          <p>Say when your side is free and how many maps you want to play.</p>
        </div>
      </li>
      <li>
        <span class="guide-num num" aria-hidden="true">2</span>
        <div>
          <b>Offer an exact time</b>
          <p>
            Another side picks a start time and offers one or more consecutive hours inside that
            window.
          </p>
        </div>
      </li>
      <li>
        <span class="guide-num num" aria-hidden="true">3</span>
        <div>
          <b>Book the scrim</b>
          <p>
            The poster accepts one offer, on the site or in its Discord thread. Other offers on that
            request close.
          </p>
        </div>
      </li>
    </ol>
    <p class="guide-foot">
      Offers expire when the window ends. Anyone signed in can scrim: players on a team post and
      offer under its name, and everyone else as their own “Name Team”. Your whole team sees its
      scrims; captains and managers can change any of them, other players only the ones they made.
      Each offer opens a private thread in #scrims for the two sides to talk. The rest of both teams
      join it once the offer is accepted.
    </p>
  </dialog>
</span>

<style>
  .guide-open {
    display: inline-flex;
    padding: 0.25rem;
    background: none;
    border: 0;
    color: var(--text-muted);
    cursor: pointer;
  }
  .guide-open:hover {
    color: inherit;
  }
  .guide-dialog {
    width: min(30rem, calc(100vw - 2rem));
    margin: auto;
    padding: 1.5rem;
    border-radius: 0;
    border: 1px solid var(--line-strong);
    background: #1d1233;
    color: var(--text-muted);
    font-size: var(--scrim-text-sm);
    box-shadow: 0 24px 64px rgba(0, 0, 0, 0.65);
  }
  .guide-dialog::backdrop {
    background: rgb(6 5 12 / 72%);
  }
  .guide-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-sm);
    margin-bottom: 1rem;
  }
  h2 {
    font-family: var(--font-display);
    font-size: var(--scrim-text-heading);
    font-weight: 700;
    color: var(--title);
  }
  ol {
    display: grid;
    gap: var(--sp-md);
    margin: 0;
    padding: 0;
    list-style: none;
  }
  li {
    display: grid;
    grid-template-columns: 1.5rem minmax(0, 1fr);
    gap: var(--sp-md);
    align-items: start;
  }
  .guide-num {
    display: grid;
    place-items: center;
    width: 1.5rem;
    height: 1.5rem;
    border: 1px solid var(--line-strong);
    border-radius: var(--r-sm);
    background: var(--scrim-surface-deep);
    color: var(--teal-text);
    font-family: var(--font-display);
    font-weight: 700;
    line-height: 1;
  }
  b {
    display: block;
    margin-bottom: 0.125rem;
    color: var(--heading);
    font-size: var(--scrim-text-body);
  }
  p {
    margin: 0;
    line-height: 1.45;
    text-wrap: pretty;
  }
  .guide-foot {
    margin-top: 0.875rem;
    padding-top: 0.75rem;
    border-top: 1px solid var(--line);
  }
</style>
