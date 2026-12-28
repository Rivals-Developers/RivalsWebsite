<script lang="ts">
  import PageContainer from '#lib/components/PageContainer.svelte'
  import PageHeading from '#lib/components/PageHeading.svelte'
  import ContentBody from '#lib/components/content/ContentBody.svelte'
  import { BookOpen, ArrowUp, Check, Link } from '@lucide/svelte'
  import { claimPageHeadingIds, contentPlainText } from '#lib/content/format.ts'
  import type { PageProps } from './$types'

  let { data }: PageProps = $props()

  /** Hidden sections are drafts: kept in the editor, never shown here. */
  const sections = $derived(
    data.rulebook.sections
      .filter((s) => !s.hidden)
      .map((s) => ({
        ...s,
        subsections: s.subsections
          .filter((sub) => !sub.hidden)
          .map((sub) => ({
            ...sub,
            subsections: sub.subsections.filter((clause) => !clause.hidden),
          })),
      }))
  )

  /**
   * Ids for `### headings` inside bodies, keyed by intro/section key. One set
   * runs through the whole page, seeded with every section anchor, so a heading
   * never takes an id a section (or another heading) already has. Built from
   * the unfiltered list, so ids stay put while searching.
   */
  const headingIds = $derived.by(() => {
    const all = sections.flatMap((s) => [
      s,
      ...s.subsections.flatMap((sub) => [sub, ...sub.subsections]),
    ])
    return claimPageHeadingIds(
      [
        ['intro', data.rulebook.intro],
        ...all.map((item) => [item.key, item.body] as [string, string]),
      ],
      all.map((item) => item.anchor)
    )
  })

  /** "Dec 13, 2026" from the stored `YYYY-MM-DD`, read as a calendar day. */
  const updatedLabel = $derived(
    new Date(`${data.updatedOn}T00:00:00Z`).toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      timeZone: 'UTC',
    })
  )

  /** Back to top shows once the reader is well into the page. */
  let showTop = $state(false)

  function toTop() {
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  let activeId = $state<string>('')
  let search = $state('')

  const matches = (q: string, title: string, body: string) =>
    title.toLowerCase().includes(q) || contentPlainText(body).toLowerCase().includes(q)

  /**
   * A section stays when it or anything under it matches. A match keeps
   * everything beneath it; otherwise only the matching branches show.
   */
  const filteredSections = $derived.by(() => {
    // Number before filtering so search results keep their real section numbers.
    const numbered = sections.map((s, i) => ({
      ...s,
      number: `${i + 1}`,
      subsections: s.subsections.map((sub, j) => ({
        ...sub,
        number: `${i + 1}.${j + 1}`,
        subsections: sub.subsections.map((clause, k) => ({
          ...clause,
          number: `${i + 1}.${j + 1}.${k + 1}`,
        })),
      })),
    }))
    const q = search.trim().toLowerCase()
    if (!q) return numbered
    return numbered
      .map((s) => {
        if (matches(q, s.title, s.body)) return s
        const subsections = s.subsections
          .map((sub) => {
            if (matches(q, sub.title, sub.body)) return sub
            const clauses = sub.subsections.filter((c) => matches(q, c.title, c.body))
            return clauses.length > 0 ? { ...sub, subsections: clauses } : null
          })
          .filter((sub) => sub !== null)
        return subsections.length > 0 ? { ...s, subsections } : null
      })
      .filter((s) => s !== null)
  })

  function scrollTo(id: string) {
    activeId = id
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  // ── Section links: click a number to copy a link straight to it ─────────
  let copiedAnchor = $state<string | null>(null)
  let copiedTimer: ReturnType<typeof setTimeout> | null = null

  async function copySectionLink(anchor: string) {
    const url = `${location.origin}${location.pathname}#${anchor}`
    // Put the anchor in the address bar too, so the link can be copied from there.
    history.replaceState(history.state, '', `#${anchor}`)
    try {
      await navigator.clipboard.writeText(url)
    } catch {
      window.prompt('Copy this link:', url)
      return
    }
    copiedAnchor = anchor
    if (copiedTimer) clearTimeout(copiedTimer)
    copiedTimer = setTimeout(() => (copiedAnchor = null), 1800)
  }

  /** Highlight the section currently in view. */
  function onScroll() {
    showTop = window.scrollY > 600
    for (const section of sections) {
      const el = document.getElementById(section.anchor)
      if (!el) continue
      const rect = el.getBoundingClientRect()
      if (rect.top <= 120 && rect.bottom > 120) {
        activeId = section.anchor
        return
      }
    }
  }
</script>

{#snippet ruleNum(number: string, anchor: string, title: string)}
  <button
    type="button"
    class={['rule-num', { 'rule-num-copied': copiedAnchor === anchor }]}
    onclick={() => copySectionLink(anchor)}
    title={copiedAnchor === anchor ? 'Link copied' : `Copy a link to ${number} ${title}`}
    aria-label={copiedAnchor === anchor ? 'Link copied' : `Copy a link to section ${number}`}
  >
    {number}
    <span class="rule-num-icon" aria-hidden="true">
      {#if copiedAnchor === anchor}<Check size={13} />{:else}<Link size={13} />{/if}
    </span>
  </button>
{/snippet}

<svelte:head><title>Rulebook</title></svelte:head>
<svelte:window onscroll={onScroll} />

<PageContainer>
  <div class="rulebook">
    <!-- Table of contents -->
    <aside class="toc">
      <div class="toc-sticky">
        <div class="toc-card">
          <div class="toc-head">
            <span class="toc-label">Contents</span>
            <span class="toc-count">{sections.length}</span>
          </div>
          <nav class="toc-nav">
            {#each sections as section, index (section.key)}
              <button
                type="button"
                class={[
                  'toc-link',
                  { 'toc-link-active': (activeId || sections[0]?.anchor) === section.anchor },
                ]}
                onclick={() => scrollTo(section.anchor)}
              >
                <span class="toc-num">{index + 1}</span>
                <span class="toc-text">{section.title}</span>
              </button>
            {/each}
          </nav>
        </div>
      </div>
    </aside>

    <!-- Content -->
    <div class="rulebook-body">
      <div class="rulebook-header">
        <PageHeading title="Rulebook" subtitle="Last updated {updatedLabel}" icon={BookOpen} />
        <p class="rulebook-changelog">
          Every change is posted in
          <a
            href="https://discord.com/channels/1296588876651040892/1322628120876023828"
            target="_blank"
            rel="noopener noreferrer">#rivals-changelog</a
          > on Discord.
        </p>
      </div>

      <input bind:value={search} class="rulebook-search" placeholder="Search the rulebook..." />

      {#if data.rulebook.intro.trim() && !search.trim()}
        <div class="rule-intro">
          <ContentBody body={data.rulebook.intro} headingIds={headingIds.get('intro')} />
        </div>
      {/if}

      {#if sections.length === 0}
        <div class="no-results">The rulebook hasn't been published yet.</div>
      {:else if filteredSections.length === 0}
        <div class="no-results">No sections match "{search}".</div>
      {:else}
        {#each filteredSections as section (section.key)}
          <section id={section.anchor} class="rule-section">
            <h2 class="rule-title">
              {@render ruleNum(section.number, section.anchor, section.title)}
              {section.title}
            </h2>
            {#if section.body.trim()}
              <ContentBody body={section.body} headingIds={headingIds.get(section.key)} />
            {/if}
            {#each section.subsections as sub (sub.key)}
              <div id={sub.anchor} class="rule-subsection">
                <h3 class="rule-subtitle">
                  {@render ruleNum(sub.number, sub.anchor, sub.title)}
                  {sub.title}
                </h3>
                {#if sub.body.trim()}
                  <ContentBody body={sub.body} headingIds={headingIds.get(sub.key)} />
                {/if}
                {#each sub.subsections as clause (clause.key)}
                  <div id={clause.anchor} class="rule-clause">
                    <h4 class="rule-clausetitle">
                      {@render ruleNum(clause.number, clause.anchor, clause.title)}
                      {clause.title}
                    </h4>
                    {#if clause.body.trim()}
                      <ContentBody body={clause.body} headingIds={headingIds.get(clause.key)} />
                    {/if}
                  </div>
                {/each}
              </div>
            {/each}
          </section>
        {/each}
      {/if}
    </div>
  </div>
</PageContainer>

{#if showTop}
  <button type="button" class="to-top" onclick={toTop} aria-label="Back to top" title="Back to top">
    <ArrowUp size={18} />
  </button>
{/if}

<style src="./page.css"></style>
