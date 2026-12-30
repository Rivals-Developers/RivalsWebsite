<!-- A match's stream or VOD, in the colors and logo of the site it opens. -->
<script lang="ts">
  import { ExternalLink, RadioTower, Video } from '@lucide/svelte'
  import TwitchIcon from '#lib/components/icons/TwitchIcon.svelte'
  import YouTubeIcon from '#lib/components/icons/YouTubeIcon.svelte'

  interface Props {
    url: string
    /** The channel's name, when an admin gave one. */
    name?: string | null
    /** The stream's own status: scheduled, live or ended. */
    status?: string | null
    vod?: boolean
    /** Fills the button with the brand color, for a match being played now. */
    live?: boolean
  }

  let { url, name, status, vod = false, live = false }: Props = $props()

  const host = $derived.by(() => {
    try {
      return new URL(url).hostname.replace(/^(www|m)\./, '')
    } catch {
      return url
    }
  })
  /** Read from the link, not the admin's platform choice, so the logo matches where it goes. */
  const brand = $derived(
    /(^|\.)twitch\.tv$/.test(host)
      ? 'twitch'
      : /(^|\.)(youtube\.com|youtu\.be)$/.test(host)
        ? 'youtube'
        : null
  )
  const site = $derived(brand === 'twitch' ? 'Twitch' : brand === 'youtube' ? 'YouTube' : host)
  const title = $derived(vod ? 'Watch VOD' : name || `Watch on ${site}`)
  /** The title already names the site when there is no channel name. */
  const metaSite = $derived(vod || name ? site : null)
</script>

<!-- An external URL; resolve() only accepts internal paths -->
<a
  href={url}
  target="_blank"
  rel="noopener noreferrer"
  title={url}
  class={['watch-link', brand && `is-${brand}`, { 'is-live': live }]}
>
  <span class="watch-icon">
    {#if brand === 'twitch'}
      <TwitchIcon size={20} />
    {:else if brand === 'youtube'}
      <YouTubeIcon size={22} />
    {:else if vod}
      <Video size={20} />
    {:else}
      <RadioTower size={20} />
    {/if}
  </span>
  <span class="watch-text">
    <span class="watch-name">{title}</span>
    {#if metaSite || status}
      <span class="watch-meta">
        {metaSite}{metaSite && status ? ' · ' : ''}<span class="watch-status">{status}</span>
      </span>
    {/if}
  </span>
  <ExternalLink size={14} class="watch-go" />
</a>

<style src="./WatchLink.css"></style>
