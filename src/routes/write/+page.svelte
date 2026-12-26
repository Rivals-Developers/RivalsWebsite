<script lang="ts">
  import '#lib/styles/admin.css'
  import { resolve } from '$app/paths'
  import { ExternalLink, Newspaper, PenLine, Pin, Plus } from '@lucide/svelte'
  import PageContainer from '#lib/components/PageContainer.svelte'
  import PageHeading from '#lib/components/PageHeading.svelte'
  import { articleDate } from '#lib/components/articles/format-date.ts'
  import type { PageProps } from './$types'

  let { data }: PageProps = $props()

  const drafts = $derived(data.articles.filter((a) => a.status === 'draft'))
  const published = $derived(data.articles.filter((a) => a.status === 'published'))
</script>

<svelte:head><title>Write</title></svelte:head>

{#snippet list(items: typeof data.articles, empty: string)}
  {#if items.length === 0}
    <p class="admin-hint">{empty}</p>
  {:else}
    <ul class="wr-list">
      {#each items as article (article.id)}
        <li class="wr-row">
          {#if article.coverUrl}
            <img src={article.coverUrl} alt="" class="wr-thumb" />
          {:else}
            <span class="wr-thumb wr-thumb-empty"><Newspaper size={16} /></span>
          {/if}
          <a href={resolve(`write/${article.id}`)} class="wr-main">
            <span class="wr-title">
              {#if article.pinned}<Pin size={12} class="wr-pin" />{/if}
              {article.title}
            </span>
            <span class="wr-meta">
              {#if data.isAdmin && article.author}{article.author.name} ·
              {/if}
              {article.status === 'published'
                ? `Published ${articleDate(article.publishedAt)}`
                : `Edited ${articleDate(article.updatedAt)}`}
            </span>
          </a>
          <div class="wr-actions">
            <a
              href={resolve(`articles/${article.slug}`)}
              class="admin-btn admin-btn-sm admin-btn-neutral"
              title={article.status === 'published' ? 'View the page' : 'Preview the draft'}
            >
              <ExternalLink size={14} />
              {article.status === 'published' ? 'View' : 'Preview'}
            </a>
            <a
              href={resolve(`write/${article.id}`)}
              class="admin-btn admin-btn-sm admin-btn-primary"
            >
              <PenLine size={14} /> Edit
            </a>
          </div>
        </li>
      {/each}
    </ul>
  {/if}
{/snippet}

<PageContainer>
  <div class="page-content-narrow space-y-6 py-6">
    <PageHeading
      title="Write"
      subtitle={data.isAdmin
        ? 'Every article on the site. As an admin you can edit, pin and remove any of them.'
        : 'Your articles. Drafts stay private until you publish them.'}
      icon={PenLine}
    >
      {#snippet actions()}
        <a href={resolve('write/new')} class="admin-btn admin-btn-accent wr-new">
          <Plus size={16} /> New article
        </a>
      {/snippet}
    </PageHeading>

    <section class="admin-card admin-card-pad space-y-3">
      <h2 class="admin-section-title">Drafts</h2>
      {@render list(drafts, 'No drafts. Start one with New article.')}
    </section>

    <section class="admin-card admin-card-pad space-y-3">
      <h2 class="admin-section-title">Published</h2>
      {@render list(published, 'Nothing published yet.')}
    </section>
  </div>
</PageContainer>

<style src="./page.css"></style>
