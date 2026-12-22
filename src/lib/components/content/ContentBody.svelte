<script lang="ts">
  import {
    CONTENT_COLOR_VALUES,
    parseContent,
    splitTableRows,
    type InlineSegment,
  } from '$lib/content/format'
  import { Link, Check } from 'lucide-svelte'
  import ClipPlayer from '$lib/components/ClipPlayer.svelte'

  /**
   * `headingIds` (from claimHeadingIds) gives each `### heading` an id, so
   * `[text](#id)` links can jump to it, plus a button that copies its link.
   */
  let {
    body,
    compact = false,
    headingIds,
  }: { body: string; compact?: boolean; headingIds?: string[] } = $props()

  const blocks = $derived(parseContent(body))

  /** Each block's heading id (undefined for non-headings or when ids aren't given). */
  const blockIds = $derived.by(() => {
    let n = 0
    return blocks.map((b) => (b.type === 'h' ? headingIds?.[n++] : undefined))
  })

  let copiedId = $state<string | null>(null)

  async function copyLink(id: string) {
    const url = `${location.origin}${location.pathname}#${id}`
    history.replaceState(history.state, '', `#${id}`)
    try {
      await navigator.clipboard.writeText(url)
      copiedId = id
      setTimeout(() => {
        if (copiedId === id) copiedId = null
      }, 1500)
    } catch {
      // No clipboard access (e.g. insecure origin): the address bar still has the link.
    }
  }
</script>

{#snippet inline(segments: InlineSegment[])}
  {#each segments as seg, i (i)}
    {#if seg.type === 'bold'}
      <strong>{seg.text}</strong>
    {:else if seg.type === 'italic'}
      <em>{seg.text}</em>
    {:else if seg.type === 'color'}
      <span
        class="cb-color"
        class:cb-color-muted={seg.color === 'gray'}
        style:color={CONTENT_COLOR_VALUES[seg.color]}>{@render inline(seg.inline)}</span
      >
    {:else if seg.type === 'link'}
      <!-- Admin-authored URLs, which may be off-site. -->
      <!-- eslint-disable svelte/no-navigation-without-resolve -->
      <a
        href={seg.href}
        target={seg.external ? '_blank' : undefined}
        rel={seg.external ? 'noopener noreferrer' : undefined}>{seg.text}</a
      >
      <!-- eslint-enable svelte/no-navigation-without-resolve -->
    {:else}
      {seg.text}
    {/if}
  {/each}
{/snippet}

<div class="content-body" class:content-body-compact={compact}>
  {#each blocks as block, i (i)}
    {#if block.type === 'h'}
      {@const id = blockIds[i]}
      <svelte:element
        this={block.level === 2 ? 'h3' : 'h4'}
        class="cb-heading"
        class:cb-heading-lg={block.level === 2}
        {id}
      >
        {@render inline(block.inline)}
        {#if id}
          <button
            type="button"
            class="cb-anchor"
            class:cb-anchor-copied={copiedId === id}
            title={copiedId === id ? 'Link copied' : 'Copy link to this heading'}
            aria-label="Copy link to this heading"
            onclick={() => copyLink(id)}
          >
            {#if copiedId === id}<Check size={14} />{:else}<Link size={14} />{/if}
          </button>
        {/if}
      </svelte:element>
    {:else if block.type === 'image'}
      <figure class="cb-figure">
        <!-- Author-supplied image; opens full size. -->
        <!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
        <a href={block.src} target="_blank" rel="noopener noreferrer" class="cb-figure-link">
          <img src={block.src} alt={block.alt} loading="lazy" decoding="async" />
        </a>
        {#if block.caption.length > 0}
          <figcaption>{@render inline(block.caption)}</figcaption>
        {/if}
      </figure>
    {:else if block.type === 'clip'}
      <div class="cb-clip"><ClipPlayer url={block.url} title="Embedded clip" /></div>
    {:else if block.type === 'divider'}
      <hr class="cb-divider" />
    {:else if block.type === 'ul' || block.type === 'ol'}
      <svelte:element this={block.type} class="cb-list cb-{block.type}">
        {#each block.items as item, j (j)}
          <li>{@render inline(item)}</li>
        {/each}
      </svelte:element>
    {:else if block.type === 'note'}
      <div class="cb-note">
        {#each block.lines as line, j (j)}
          {#if j > 0}<br />{/if}{@render inline(line)}
        {/each}
      </div>
    {:else if block.type === 'table' && block.split}
      {@const cards = splitTableRows(block.rows)}
      <div class="cb-table-cards">
        {#each cards as card, j (j)}
          <div class="cb-table-wrap cb-table-card">
            <table class="cb-table">
              {#if card.title}
                <caption class="cb-table-card-title">{@render inline(card.title)}</caption>
              {/if}
              <tbody>
                {#each card.rows as cells, k (k)}
                  <tr>
                    {#each cells as cell, m (m)}
                      <td>{@render inline(cell)}</td>
                    {/each}
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
        {/each}
      </div>
    {:else if block.type === 'table'}
      <div class="cb-table-wrap">
        <table class="cb-table">
          {#if block.head}
            <thead>
              <tr>
                {#each block.head as cell, j (j)}
                  <th scope="col">{@render inline(cell)}</th>
                {/each}
              </tr>
            </thead>
          {/if}
          <tbody>
            {#each block.rows as row, j (j)}
              {#if row.type === 'group'}
                <tr class="cb-table-group">
                  <th scope="colgroup" colspan={block.columns}>{@render inline(row.inline)}</th>
                </tr>
              {:else}
                <tr>
                  {#each row.cells as cell, k (k)}
                    <td>{@render inline(cell)}</td>
                  {/each}
                </tr>
              {/if}
            {/each}
          </tbody>
        </table>
      </div>
    {:else if block.type === 'p'}
      <p class="cb-para">
        {#each block.lines as line, j (j)}
          {#if j > 0}{/if}{@render inline(line)}
        {/each}
      </p>
    {/if}
  {/each}
</div>

<style src="./ContentBody.css"></style>
