<script lang="ts">
  import { resolve } from '$app/paths'
  import { ArrowRight, Newspaper, Pin } from '@lucide/svelte'
  import type { ArticleSummary } from '#lib/content/articles.ts'
  import { articleDate } from './format-date'

  /** `fill`: stretch to the parent's height and scroll the list inside it. */
  let { articles, fill = false }: { articles: ArticleSummary[]; fill?: boolean } = $props()
</script>

<!-- The home sidebar; same panel look as Recent Discussion on /matches. -->
<section class={['latest', { 'latest-fill': fill }]}>
  <div class="latest-head">
    <Newspaper size={16} />
    <h2 class="latest-title">Articles</h2>
    <a href={resolve('/articles')} class="latest-all">All <ArrowRight size={12} /></a>
  </div>
  <ul class="latest-list">
    {#each articles as article (article.id)}
      <li>
        <a href={resolve(`articles/${article.slug}`)} class="latest-item">
          {#if article.coverThumbUrl}
            <img
              src={article.coverThumbUrl}
              alt=""
              class="latest-thumb"
              width="56"
              height="40"
              loading="lazy"
              decoding="async"
            />
          {:else}
            <span class="latest-thumb latest-thumb-empty"><Newspaper size={16} /></span>
          {/if}
          <span class="latest-text">
            <span class="latest-name">
              {#if article.pinned}<Pin size={11} class="latest-pin" />{/if}
              {article.title}
            </span>
            <span class="latest-byline">
              {#if article.author}<span class="latest-author">{article.author.name}</span>
                <span class="latest-dot">·</span>{/if}
              <span>{articleDate(article.publishedAt)}</span>
            </span>
          </span>
        </a>
      </li>
    {/each}
  </ul>
</section>

<style src="./LatestArticles.css"></style>
