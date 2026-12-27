<script lang="ts">
  import { page } from '$app/state'
  import { resolve } from '$app/paths'
  import PageContainer from '#lib/components/PageContainer.svelte'
  import DiscordIcon from '#lib/components/icons/DiscordIcon.svelte'
  import { Home, RotateCcw } from '@lucide/svelte'

  /**
   * Pages that 404 until they are opened (season info, articles), so a link
   * shared early gets a "not yet" instead of a dead end.
   */
  const GATED = ['/rulebook', '/faq', '/team-balance', '/articles', '/signup']

  const status = $derived(page.status)
  const notFound = $derived(status === 404)
  const gated = $derived(
    notFound && GATED.some((p) => page.url.pathname === p || page.url.pathname.startsWith(`${p}/`))
  )

  const title = $derived(
    gated ? "This page isn't open yet" : notFound ? 'Page not found' : 'Something went wrong'
  )
  const text = $derived(
    gated
      ? 'It goes live with the season announcement. Keep an eye on the Discord for when it opens.'
      : notFound
        ? 'The link may be old or mistyped, or the page may have moved.'
        : 'Try again in a moment. If it keeps happening, use Report a bug in the corner.'
  )
</script>

<svelte:head><title>{title}</title></svelte:head>

<PageContainer>
  <div class="err-wrap">
    <section class="err-card" aria-labelledby="err-title">
      <span class="err-code">{status}</span>
      <h1 id="err-title" class="err-title">{title}</h1>
      <p class="err-text">{text}</p>
      <div class="err-actions">
        <a href={resolve('/')} class="err-btn err-btn-primary"><Home size={15} /> Home</a>
        {#if gated}
          <a
            href="https://discord.gg/JpTYg2662C"
            class="err-btn"
            target="_blank"
            rel="noopener noreferrer"><DiscordIcon size={15} /> Discord</a
          >
        {:else if !notFound}
          <button type="button" class="err-btn" onclick={() => location.reload()}>
            <RotateCcw size={15} /> Try again
          </button>
        {/if}
      </div>
    </section>
  </div>
</PageContainer>

<style>
  .err-wrap {
    display: flex;
    justify-content: center;
    padding: 4rem 1rem 6rem;
  }

  .err-card {
    width: 100%;
    max-width: 28rem;
    padding: 2rem 1.75rem;
    border-radius: var(--surface-radius);
    border: 1px solid rgba(255, 255, 255, 0.08);
    background: rgba(20, 10, 36, 0.55);
    text-align: center;
  }

  .err-code {
    display: inline-block;
    padding: 0.125rem 0.625rem;
    border-radius: var(--r-sm);
    background: rgba(192, 132, 252, 0.14);
    color: var(--accent-text);
    font-size: var(--fs-label);
    font-weight: 700;
    font-variant-numeric: tabular-nums;
  }

  .err-title {
    margin: 0.875rem 0 0.5rem;
    font-size: var(--fs-heading);
    font-weight: 700;
    color: var(--text);
  }

  .err-text {
    margin: 0 auto;
    max-width: 34ch;
    font-size: var(--fs-body);
    line-height: 1.6;
    color: rgba(255, 255, 255, 0.65);
  }

  .err-actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: var(--sp-sm);
    margin-top: 1.5rem;
  }

  .err-btn {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-xs);
    min-height: 2.5rem;
    padding: 0 1rem;
    border-radius: var(--r-lg);
    border: 1px solid rgba(255, 255, 255, 0.14);
    background: transparent;
    color: rgba(255, 255, 255, 0.85);
    font-size: var(--fs-body);
    font-weight: 600;
    cursor: pointer;
    transition: background-color 0.15s;
  }

  .err-btn:hover {
    background: rgba(255, 255, 255, 0.06);
  }

  .err-btn-primary {
    border-color: transparent;
    background: var(--main);
    color: var(--main-ink);
    clip-path: var(--clip);
    outline-color: var(--main-ink);
    outline-offset: -5px;
  }

  .err-btn-primary:hover {
    background: var(--main-hover);
  }
</style>
