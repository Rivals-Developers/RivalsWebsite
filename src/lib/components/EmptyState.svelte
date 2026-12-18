<!--
  "Nothing here yet": a dashed frame with an icon, a short title, a line of what to do next and
  optional buttons. size="lg" for a page or section that is empty (adds a faint outlined
  watermark when `mark` is set); size="sm" for a filtered list or a box inside a card.
  `fill` stretches it to fill a flex parent and centers the content.
-->
<script lang="ts">
  import type { ComponentType, Snippet } from 'svelte'

  interface Props {
    title: string
    /** Plain text under the title. For links or markup, pass children instead. */
    text?: string
    /** A lucide-svelte icon, as PageHeading takes. */
    icon?: ComponentType
    /** Outlined watermark text in the corner, e.g. "No matches". Large size only. */
    mark?: string
    size?: 'lg' | 'sm'
    fill?: boolean
    children?: Snippet
    actions?: Snippet
  }

  let {
    title,
    text,
    icon: Icon,
    mark,
    size = 'lg',
    fill = false,
    children,
    actions,
  }: Props = $props()
</script>

<div class="empty-state-box" class:is-sm={size === 'sm'} class:is-fill={fill}>
  {#if mark && size === 'lg'}<span class="empty-state-mark" aria-hidden="true">{mark}</span>{/if}
  {#if Icon}<Icon size={size === 'sm' ? 28 : 40} class="empty-state-icon" />{/if}
  <p class="empty-state-title">{title}</p>
  {#if text}<p class="empty-state-text">{text}</p>{/if}
  {#if children}<div class="empty-state-text">{@render children()}</div>{/if}
  {#if actions}<div class="empty-state-actions">{@render actions()}</div>{/if}
</div>

<style src="./EmptyState.css"></style>
