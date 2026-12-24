<script lang="ts">
  import { resolve } from '$app/paths'
  import { Newspaper, Pin, PenLine } from '@lucide/svelte'
  import PageContainer from '#lib/components/PageContainer.svelte'
  import PageHeading from '#lib/components/PageHeading.svelte'
  import EmptyState from '#lib/components/EmptyState.svelte'
  import { articleDate } from '#lib/components/articles/format-date.ts'
  import type { PageProps } from './$types'

  let { data }: PageProps = $props()

  const canWrite = $derived(data.user?.role === 'writer' || data.user?.role === 'admin')
  /** The newest (or pinned) article leads as a wide card; the rest go in the grid. */
  const lead = $derived(data.articles[0] ?? null)
  const rest = $derived(data.articles.slice(1))
</script>

<svelte:head><title>Articles</title></svelte:head>

{#snippet byline(article: (typeof data.articles)[number])}
  <span class="ar-byline">
    {#if article.author}<span class="ar-author">{article.author.name}</span>
      <span class="ar-dot">·</span>{/if}
    <span>{articleDate(article.publishedAt)}</span>
  </span>
{/snippet}

<PageContainer>
  <div class="py-6">
    <PageHeading title="Articles" subtitle="News, recaps and features from the league.">
      {#snippet actions()}
        {#if canWrite}
          <a href={resolve('/write')} class="ar-write"><PenLine size={14} /> Write</a>
        {/if}
      {/snippet}
    </PageHeading>

    {#if !lead}
      <EmptyState
        icon={Newspaper}
        title="No articles yet"
        text="Match recaps, previews and league news show up here once they're published."
        mark="No articles"
      >
        {#snippet actions()}
          {#if canWrite}<a href={resolve('/write')} class="is-primary">Write the first one</a>{/if}
        {/snippet}
      </EmptyState>
    {:else}
      <a href={resolve(`articles/${lead.slug}`)} class="ar-lead">
        {#if lead.coverUrl}
          <img src={lead.coverUrl} alt="" class="ar-lead-cover" />
        {:else}
          <span class="ar-lead-cover ar-cover-empty"><Newspaper size={40} /></span>
        {/if}
        <span class="ar-lead-text">
          {#if lead.pinned}<span class="ar-pinned"><Pin size={12} /> Pinned</span>{/if}
          <span class="ar-lead-title">{lead.title}</span>
          {#if lead.summary}<span class="ar-summary">{lead.summary}</span>{/if}
          {@render byline(lead)}
        </span>
      </a>

      {#if rest.length > 0}
        <div class="ar-grid">
          {#each rest as article (article.id)}
            <a href={resolve(`articles/${article.slug}`)} class="ar-card">
              {#if article.coverUrl}
                <img src={article.coverUrl} alt="" class="ar-card-cover" loading="lazy" />
              {:else}
                <span class="ar-card-cover ar-cover-empty"><Newspaper size={28} /></span>
              {/if}
              <span class="ar-card-text">
                {#if article.pinned}<span class="ar-pinned"><Pin size={12} /> Pinned</span>{/if}
                <span class="ar-card-title">{article.title}</span>
                {#if article.summary}<span class="ar-summary ar-summary-clamp"
                    >{article.summary}</span
                  >{/if}
                {@render byline(article)}
              </span>
            </a>
          {/each}
        </div>
      {/if}
    {/if}
  </div>
</PageContainer>

<style src="./page.css"></style>
