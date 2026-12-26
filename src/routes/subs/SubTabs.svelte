<!-- The page's two jobs, for an admin who isn't on a team, one at a time. Both stay in place, so nothing typed is lost. -->
<script lang="ts">
  import { untrack, type Snippet } from 'svelte'

  let {
    find,
    available,
    start = 'find',
  }: { find: Snippet; available: Snippet; start?: 'find' | 'available' } = $props()

  const TABS = [
    { id: 'find', label: 'Find a sub' },
    { id: 'available', label: 'Join a team' },
  ] as const
  type Tab = (typeof TABS)[number]['id']
  let open = $state<Tab>(untrack(() => start))
  const buttons = $state<Partial<Record<Tab, HTMLButtonElement>>>({})

  function show(tab: Tab) {
    open = tab
    const url = new URL(window.location.href)
    if (tab === 'find') url.searchParams.delete('tab')
    else url.searchParams.set('tab', tab)
    window.history.replaceState(window.history.state, '', url)
  }
  function onkeydown(event: KeyboardEvent) {
    const other = open === 'find' ? 'available' : 'find'
    const next = { ArrowLeft: other, ArrowRight: other, Home: 'find', End: 'available' }[event.key]
    if (!next) return
    event.preventDefault()
    show(next as Tab)
    buttons[next as Tab]?.focus()
  }
</script>

<div class="tabs" role="tablist" aria-label="Sub finder">
  {#each TABS as { id, label } (id)}
    <button
      bind:this={buttons[id]}
      type="button"
      role="tab"
      id="subs-tab-{id}"
      aria-controls="subs-panel-{id}"
      aria-selected={open === id}
      tabindex={open === id ? 0 : -1}
      onclick={() => show(id)}
      {onkeydown}>{label}</button
    >
  {/each}
</div>
{#each TABS as { id } (id)}
  <div role="tabpanel" id="subs-panel-{id}" aria-labelledby="subs-tab-{id}" hidden={open !== id}>
    {@render (id === 'find' ? find : available)()}
  </div>
{/each}
