<script lang="ts">
  import { resolve } from '$app/paths'
  import { ArrowLeft, Clock, EyeOff, PenLine } from '@lucide/svelte'
  import PageContainer from '#lib/components/PageContainer.svelte'
  import ContentBody from '#lib/components/content/ContentBody.svelte'
  import CommentThread from '#lib/components/CommentThread.svelte'
  import { articleDate } from '#lib/components/articles/format-date.ts'
  import { claimHeadingIds } from '#lib/content/format.ts'
  import { readingMinutes } from '#lib/content/articles.ts'
  import type { PageProps } from './$types'

  let { data }: PageProps = $props()

  const article = $derived(data.article)
  const isDraft = $derived(article.status !== 'published')
  /** Headings get ids so a section can be linked to, like the rulebook. */
  const headingIds = $derived(claimHeadingIds(article.body, new Set(['comments'])))
</script>

<svelte:head><title>{article.title} · Articles</title></svelte:head>

<PageContainer>
  <article class="page-content-narrow at py-6">
    <div class="at-top">
      <a href={resolve('/articles')} class="at-back"><ArrowLeft size={14} /> Articles</a>
      {#if data.canEdit}
        <a href={resolve(`write/${article.id}`)} class="at-edit"><PenLine size={14} /> Edit</a>
      {/if}
    </div>

    {#if isDraft}
      <div class="at-draft">
        <EyeOff size={15} /> Draft: only you{data.viewer.isAdmin ? ' and other admins' : ''} can see this
        page. Publish it from the editor.
      </div>
    {/if}

    <header class="at-head">
      <h1 class="at-title">{article.title}</h1>
      {#if article.summary}<p class="at-summary">{article.summary}</p>{/if}
      <div class="at-byline">
        {#if article.author}
          <a href={resolve(`players/${article.author.id}`)} class="at-author">
            {article.author.name}
          </a>
          <span class="at-dot">·</span>
        {/if}
        {#if article.publishedAt}
          <time datetime={article.publishedAt}>{articleDate(article.publishedAt)}</time>
          <span class="at-dot">·</span>
        {/if}
        <span class="at-read"><Clock size={12} /> {readingMinutes(article.body)} min read</span>
      </div>
    </header>

    {#if article.coverUrl}
      <img src={article.coverUrl} alt="" class="at-cover" />
    {/if}

    <div class="at-body">
      <ContentBody body={article.body} {headingIds} />
    </div>

    {#if !isDraft}
      <div id="comments" class="at-comments">
        <CommentThread
          entityType="article"
          entityId={article.id}
          comments={data.comments}
          viewerId={data.viewer.profileId}
          isAdmin={data.viewer.isAdmin}
        />
      </div>
    {/if}
  </article>
</PageContainer>

<style src="./page.css"></style>
