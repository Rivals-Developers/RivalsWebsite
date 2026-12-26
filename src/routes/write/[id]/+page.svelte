<script lang="ts">
  import '#lib/styles/admin.css'
  import { onMount } from 'svelte'
  import { resolve } from '$app/paths'
  import { goto, replaceState } from '$app/navigation'
  import {
    ArrowLeft,
    Bold,
    ChevronDown,
    ChevronRight,
    Columns2,
    ExternalLink,
    Eye,
    EyeOff,
    Film,
    Heading2,
    Heading3,
    ImagePlus,
    Italic,
    Link2,
    List,
    ListOrdered,
    Loader2,
    Minus,
    Palette,
    PenLine,
    Quote,
    RotateCcw,
    Save,
    Send,
    Table,
    Trash2,
    Upload,
    X,
  } from '@lucide/svelte'
  import PageContainer from '#lib/components/PageContainer.svelte'
  import CustomSelect from '#lib/components/CustomSelect.svelte'
  import ContentBody from '#lib/components/content/ContentBody.svelte'
  import { CONTENT_COLOR_VALUES, CONTENT_COLORS, FORMAT_HELP } from '#lib/content/format.ts'
  import {
    articleSlug,
    normalizeArticleInput,
    readingMinutes,
    validateArticleInput,
    ARTICLE_LIMITS,
    type Article,
    type ArticleStatus,
  } from '#lib/content/articles.ts'
  import {
    ARTICLE_IMAGE_MAX_DIMENSION,
    ARTICLE_IMAGE_TYPES,
    MAX_ARTICLE_IMAGE_BYTES,
  } from '#lib/content/article-media.ts'
  import {
    TABLE_TEMPLATE,
    colorSelection,
    imageMarkup,
    insertBlock,
    insertLink,
    prefixLines,
    wrapSelection,
    type TextEdit,
  } from '#lib/content/editor-actions.ts'
  import { parseClipUrl } from '#lib/media/clip-embed.ts'
  import { shrinkImage } from '#lib/images/shrink-logo.ts'
  import type { PageProps } from './$types'

  let { data }: PageProps = $props()

  /*
   * Same model as the rulebook editor: one draft, saved whole. Nothing reaches
   * the public page until Save or Publish, and Discard puts back the last save.
   */
  type Draft = {
    title: string
    slug: string
    summary: string
    body: string
    coverImagePath: string | null
    pinned: boolean
    /** Blank when the author's profile was deleted. */
    authorId: string
  }

  function draftFrom(article: Article | null): Draft {
    return {
      title: article?.title ?? '',
      slug: article?.slug ?? '',
      summary: article?.summary ?? '',
      body: article?.body ?? '',
      coverImagePath: article?.coverImagePath ?? null,
      pinned: article?.pinned ?? false,
      authorId: article ? (article.author?.id ?? '') : data.viewerProfileId,
    }
  }

  const authorOptions = $derived(data.authors.map((a) => ({ value: a.id, label: a.name })))

  const snapshot = (value: unknown) => JSON.stringify(value)

  const BODY_PLACEHOLDER =
    'Start writing…\n\nSelect text and use the toolbar to format it. Paste or drag in images; ' +
    'paste a YouTube or Twitch link on its own line to embed it.'

  // Seeded once from the load; saves update these in place.
  // svelte-ignore state_referenced_locally
  const initial = data.article
  let articleId = $state(initial?.id ?? null)
  let status = $state<ArticleStatus>(initial?.status ?? 'draft')
  /** The slug the public page is at right now (the saved one). */
  let liveSlug = $state(initial?.slug ?? null)
  let updatedAt = $state(initial?.updatedAt ?? null)
  let draft = $state<Draft>(draftFrom(initial))
  let saved = $state(snapshot(draftFrom(initial)))
  let coverUrl = $state(initial?.coverUrl ?? null)
  let savedCoverUrl = $state(initial?.coverUrl ?? null)

  const dirty = $derived(snapshot(draft) !== saved)
  const isNew = $derived(articleId === null)
  const words = $derived(draft.body.split(/\s+/).filter(Boolean).length)

  let mode = $state<'write' | 'split' | 'preview'>('write')
  let showHelp = $state(false)
  let busy = $state<null | 'save' | 'publish' | 'unpublish' | 'delete'>(null)
  let uploading = $state(0)
  let dragging = $state(false)
  let message = $state<{ kind: 'ok' | 'error'; text: string } | null>(null)

  let textarea = $state<HTMLTextAreaElement | null>(null)
  let imageInput = $state<HTMLInputElement | null>(null)
  let coverInput = $state<HTMLInputElement | null>(null)

  onMount(() => {
    // Side by side when there is room for it.
    if (window.innerWidth >= 1100) mode = 'split'
    const warn = (event: BeforeUnloadEvent) => {
      if (dirty) event.preventDefault()
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  })

  // ── Editing the body ─────────────────────────────────────────────────────

  /**
   * Applies one toolbar edit through the browser's own insertText, so Ctrl+Z
   * undoes it like typing; falls back to setRangeText where that is missing.
   */
  function applyEdit(edit: TextEdit) {
    const el = textarea
    if (!el) return
    el.focus()
    el.setSelectionRange(edit.start, edit.end)
    const inserted =
      document.execCommand?.('insertText', false, edit.text) &&
      el.value.slice(edit.start, edit.start + edit.text.length) === edit.text
    if (!inserted) {
      el.setRangeText(edit.text, edit.start, edit.end, 'end')
      el.dispatchEvent(new Event('input', { bubbles: true }))
    }
    el.setSelectionRange(edit.select[0], edit.select[1])
  }

  function selection(): [number, number] {
    const el = textarea
    if (!el) return [draft.body.length, draft.body.length]
    return [el.selectionStart, el.selectionEnd]
  }

  function act(make: (value: string, start: number, end: number) => TextEdit) {
    const [start, end] = selection()
    applyEdit(make(textarea?.value ?? draft.body, start, end))
  }

  const bold = () => act((v, s, e) => wrapSelection(v, s, e, '**', 'bold text'))
  const italic = () => act((v, s, e) => wrapSelection(v, s, e, '*', 'italic text'))

  /** The row of colour swatches under the toolbar. */
  let colorsOpen = $state(false)
  const toggleColors = () => {
    panel = null
    colorsOpen = !colorsOpen
  }
  const color = (c: string | null) => act((v, s, e) => colorSelection(v, s, e, c))

  type Tool = { label: string; icon: typeof Bold; run: () => void; shortcut?: string }

  const tools: Tool[][] = [
    [
      { label: 'Bold', icon: Bold, run: bold, shortcut: 'Ctrl+B' },
      { label: 'Italic', icon: Italic, run: italic, shortcut: 'Ctrl+I' },
      { label: 'Text colour', icon: Palette, run: toggleColors },
    ],
    [
      {
        label: 'Large heading',
        icon: Heading2,
        run: () => act((v, s, e) => prefixLines(v, s, e, '## ')),
      },
      {
        label: 'Small heading',
        icon: Heading3,
        run: () => act((v, s, e) => prefixLines(v, s, e, '### ')),
      },
    ],
    [
      { label: 'Bullet list', icon: List, run: () => act((v, s, e) => prefixLines(v, s, e, '- ')) },
      {
        label: 'Numbered list',
        icon: ListOrdered,
        run: () => act((v, s, e) => prefixLines(v, s, e, (i) => `${i + 1}. `)),
      },
      {
        label: 'Highlighted note',
        icon: Quote,
        run: () => act((v, s, e) => prefixLines(v, s, e, '> ')),
      },
    ],
    [
      { label: 'Link', icon: Link2, run: () => openPanel('link'), shortcut: 'Ctrl+K' },
      { label: 'Image', icon: ImagePlus, run: () => openPanel('image') },
      { label: 'Clip (YouTube, Twitch, Streamable)', icon: Film, run: () => openPanel('clip') },
    ],
    [
      {
        label: 'Table',
        icon: Table,
        run: () => act((v, s, e) => insertBlock(v, s, e, TABLE_TEMPLATE, 'Column')),
      },
      { label: 'Divider', icon: Minus, run: () => act((v, s, e) => insertBlock(v, s, e, '---')) },
    ],
  ]

  function onBodyKeydown(event: KeyboardEvent) {
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return
    const key = event.key.toLowerCase()
    if (key === 'b') bold()
    else if (key === 'i') italic()
    else if (key === 'k') openPanel('link')
    else return
    event.preventDefault()
  }

  // ── Link / image / clip panel ────────────────────────────────────────────

  let panel = $state<null | 'link' | 'image' | 'clip'>(null)
  /** Where the caret was when the panel opened; focus moves into the panel. */
  let panelRange: [number, number] = [0, 0]
  let panelUrl = $state('')
  let panelText = $state('')

  const clipEmbed = $derived(panel === 'clip' ? parseClipUrl(panelUrl) : null)
  const panelUrlValid = $derived(
    /^https?:\/\/\S+$/i.test(panelUrl.trim()) || /^\/\S*$/.test(panelUrl.trim())
  )

  function openPanel(kind: 'link' | 'image' | 'clip') {
    panelRange = selection()
    panelUrl = ''
    panelText = kind === 'link' ? draft.body.slice(panelRange[0], panelRange[1]) : ''
    colorsOpen = false
    panel = kind
  }

  function closePanel(refocus = true) {
    panel = null
    if (refocus && textarea) {
      textarea.focus()
      textarea.setSelectionRange(panelRange[0], panelRange[1])
    }
  }

  function submitPanel(event: SubmitEvent) {
    event.preventDefault()
    const url = panelUrl.trim()
    if (!panelUrlValid) return
    const [start, end] = panelRange
    const value = textarea?.value ?? draft.body
    const kind = panel
    closePanel(false)
    if (kind === 'link') applyEdit(insertLink(value, start, end, url, panelText))
    else if (kind === 'image')
      applyEdit(insertBlock(value, start, end, imageMarkup(url, panelText)))
    else if (kind === 'clip') applyEdit(insertBlock(value, start, end, url))
  }

  // ── Images ───────────────────────────────────────────────────────────────

  /** Photos are shrunk in the browser first; GIFs go up as they are to keep the animation. */
  async function uploadImage(file: File): Promise<{ path: string; url: string }> {
    if (!(ARTICLE_IMAGE_TYPES as readonly string[]).includes(file.type)) {
      throw new Error(`${file.name || 'That file'} is not a PNG, JPEG, WebP or GIF.`)
    }
    const ready =
      file.type === 'image/gif' ? file : await shrinkImage(file, ARTICLE_IMAGE_MAX_DIMENSION)
    if (ready.size > MAX_ARTICLE_IMAGE_BYTES) {
      throw new Error(`${file.name || 'That image'} is over 5 MB.`)
    }
    const form = new FormData()
    form.append('file', ready)
    const response = await fetch('/api/articles/media', { method: 'POST', body: form })
    const result = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(result.message ?? 'Upload failed')
    return result
  }

  /** Uploads each image and places it at `range`, one after another. */
  async function insertImages(files: File[], range: [number, number], caption = '') {
    const images = files.filter((f) => f.type.startsWith('image/'))
    if (images.length === 0) return
    message = null
    uploading += images.length
    let [start, end] = range
    for (const file of images) {
      try {
        const { url } = await uploadImage(file)
        const edit = insertBlock(
          textarea?.value ?? draft.body,
          start,
          end,
          imageMarkup(url, caption)
        )
        applyEdit(edit)
        start = end = edit.select[1]
      } catch (err) {
        message = { kind: 'error', text: err instanceof Error ? err.message : 'Upload failed' }
      } finally {
        uploading -= 1
      }
    }
  }

  function onImagePicked(event: Event) {
    const input = event.currentTarget as HTMLInputElement
    const files = Array.from(input.files ?? [])
    input.value = ''
    const caption = panelText
    const range = panelRange
    closePanel(false)
    insertImages(files, range, caption)
  }

  function onPaste(event: ClipboardEvent) {
    const files = Array.from(event.clipboardData?.files ?? []).filter((f) =>
      f.type.startsWith('image/')
    )
    if (files.length === 0) return
    event.preventDefault()
    insertImages(files, selection())
  }

  function hasFiles(event: DragEvent) {
    return Array.from(event.dataTransfer?.types ?? []).includes('Files')
  }

  function onDragOver(event: DragEvent) {
    if (!hasFiles(event)) return
    event.preventDefault()
    dragging = true
  }

  function onDrop(event: DragEvent) {
    dragging = false
    if (!hasFiles(event)) return
    event.preventDefault()
    insertImages(Array.from(event.dataTransfer?.files ?? []), selection())
  }

  async function onCoverPicked(event: Event) {
    const input = event.currentTarget as HTMLInputElement
    const file = input.files?.[0]
    input.value = ''
    if (!file) return
    message = null
    uploading += 1
    try {
      const { path, url } = await uploadImage(file)
      draft.coverImagePath = path
      coverUrl = url
    } catch (err) {
      message = { kind: 'error', text: err instanceof Error ? err.message : 'Upload failed' }
    } finally {
      uploading -= 1
    }
  }

  function removeCover() {
    draft.coverImagePath = null
    coverUrl = null
  }

  // ── Saving ───────────────────────────────────────────────────────────────

  function adopt(article: Article) {
    articleId = article.id
    status = article.status
    liveSlug = article.slug
    updatedAt = article.updatedAt
    coverUrl = savedCoverUrl = article.coverUrl
    draft = draftFrom(article)
    saved = snapshot(draft)
  }

  async function save(nextStatus?: ArticleStatus) {
    const problems = validateArticleInput(normalizeArticleInput(draft))
    if (problems.length > 0) {
      message = { kind: 'error', text: problems.join(' ') }
      return
    }

    busy = nextStatus === 'published' ? 'publish' : nextStatus === 'draft' ? 'unpublish' : 'save'
    message = null
    const creating = articleId === null
    try {
      const response = await fetch(creating ? '/api/articles' : `/api/articles/${articleId}`, {
        method: creating ? 'POST' : 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          article: $state.snapshot(draft),
          status: nextStatus,
          pinned: data.isAdmin ? draft.pinned : undefined,
          authorProfileId: data.isAdmin ? draft.authorId || undefined : undefined,
          expectedUpdatedAt: updatedAt,
        }),
      })
      const result = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(result.message ?? 'Save failed')

      adopt(result.article)
      if (creating) replaceState(resolve(`write/${result.article.id}`), {})
      message = {
        kind: 'ok',
        text:
          nextStatus === 'published'
            ? 'Published. It is live on the site and in the home-page sidebar.'
            : nextStatus === 'draft'
              ? 'Unpublished. Only you can see it now.'
              : status === 'published'
                ? 'Saved. The public page updates within a minute.'
                : 'Draft saved.',
      }
    } catch (err) {
      message = { kind: 'error', text: err instanceof Error ? err.message : 'Save failed' }
    } finally {
      busy = null
    }
  }

  function discard() {
    draft = JSON.parse(saved)
    coverUrl = savedCoverUrl
    message = null
  }

  async function remove() {
    if (!articleId) return
    if (
      !confirm(`Delete "${draft.title || 'this article'}" and its comments? This can't be undone.`)
    ) {
      return
    }
    busy = 'delete'
    try {
      const response = await fetch(`/api/articles/${articleId}`, { method: 'DELETE' })
      const result = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(result.message ?? 'Delete failed')
      saved = snapshot(draft) // nothing left to warn about
      await goto(resolve('/write'))
    } catch (err) {
      message = { kind: 'error', text: err instanceof Error ? err.message : 'Delete failed' }
      busy = null
    }
  }

  function onWindowKeydown(event: KeyboardEvent) {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault()
      if (!busy && (dirty || isNew)) save()
    }
  }

  function formatTime(iso: string | null) {
    return iso ? new Date(iso).toLocaleString() : 'not yet'
  }
</script>

<svelte:head
  ><title>{isNew ? 'New article' : `Edit: ${draft.title || 'article'}`}</title></svelte:head
>
<svelte:window onkeydown={onWindowKeydown} />

<PageContainer>
  <div class="mx-auto w-full max-w-7xl min-w-0 space-y-5 py-6 sm:py-8">
    <header class="admin-import-head">
      <div class="min-w-0">
        <h1 class="admin-import-title flex items-center gap-2">
          {isNew ? 'New article' : 'Edit article'}
          <span class="ed-status" class:ed-status-live={status === 'published'}>
            {status === 'published' ? 'Published' : 'Draft'}
          </span>
        </h1>
        <p class="admin-hint mt-1">
          Write in the box below and use the toolbar for formatting, images and clips. Drafts are
          private until you publish.
        </p>
      </div>
      <a href={resolve('/write')} class="admin-back-link"><ArrowLeft size={14} /> All articles</a>
    </header>

    <!-- Sticky so Save and Publish stay in reach on a long article. -->
    <div class="ed-bar">
      <div class="ed-bar-meta">
        <span>Last saved: {formatTime(updatedAt)}</span>
        {#if dirty}<span class="ed-unsaved">Unsaved changes</span>{/if}
        {#if uploading > 0}
          <span class="ed-uploading"><Loader2 size={12} class="animate-spin" /> Uploading…</span>
        {/if}
      </div>
      <div class="ed-bar-actions">
        {#if liveSlug}
          <a
            href={resolve(`articles/${liveSlug}`)}
            target="_blank"
            rel="noopener"
            class="admin-btn admin-btn-sm admin-btn-neutral"
          >
            <ExternalLink size={14} />
            {status === 'published' ? 'View page' : 'Preview page'}
          </a>
        {/if}
        <button
          type="button"
          class="admin-btn admin-btn-sm admin-btn-neutral"
          disabled={!dirty || busy !== null}
          onclick={discard}
        >
          <RotateCcw size={14} /> Discard
        </button>
        {#if status === 'published'}
          <button
            type="button"
            class="admin-btn admin-btn-sm admin-btn-neutral"
            disabled={busy !== null}
            onclick={() => save('draft')}
          >
            {#if busy === 'unpublish'}<Loader2 size={14} class="animate-spin" />{:else}<EyeOff
                size={14}
              />{/if}
            Unpublish
          </button>
          <button
            type="button"
            class="admin-btn admin-btn-sm admin-btn-primary"
            disabled={!dirty || busy !== null || uploading > 0}
            onclick={() => save()}
          >
            {#if busy === 'save'}<Loader2 size={14} class="animate-spin" />{:else}<Save
                size={14}
              />{/if}
            Save
          </button>
        {:else}
          <button
            type="button"
            class="admin-btn admin-btn-sm admin-btn-neutral"
            disabled={(!dirty && !isNew) || busy !== null || uploading > 0}
            onclick={() => save()}
          >
            {#if busy === 'save'}<Loader2 size={14} class="animate-spin" />{:else}<Save
                size={14}
              />{/if}
            Save draft
          </button>
          <button
            type="button"
            class="admin-btn admin-btn-sm admin-btn-accent"
            disabled={busy !== null || uploading > 0}
            onclick={() => save('published')}
          >
            {#if busy === 'publish'}<Loader2 size={14} class="animate-spin" />{:else}<Send
                size={14}
              />{/if}
            Publish
          </button>
        {/if}
      </div>
    </div>

    {#if message}
      <div
        class={`admin-alert ${message.kind === 'error' ? 'admin-alert-error' : 'admin-alert-success'}`}
      >
        {message.text}
      </div>
    {/if}

    <!-- Details: what cards, the sidebar and link previews show. -->
    <section class="admin-card admin-card-pad ed-details">
      <div class="ed-details-fields">
        <label class="space-y-1">
          <span class="admin-label">Title</span>
          <input
            class="admin-input ed-title"
            bind:value={draft.title}
            maxlength={ARTICLE_LIMITS.title}
            placeholder="Week 3 recap: upsets all round"
          />
        </label>
        <label class="space-y-1">
          <span class="admin-label">Summary <span class="ed-optional">(optional)</span></span>
          <textarea
            class="admin-textarea"
            rows="2"
            bind:value={draft.summary}
            maxlength={ARTICLE_LIMITS.summary}
            placeholder="One or two sentences shown under the title, on the Articles page and in Discord link previews."
          ></textarea>
        </label>
        <label class="space-y-1">
          <span class="admin-label">Link</span>
          <div class="ed-slug">
            <span class="ed-slug-prefix">/articles/</span>
            <input
              class="admin-input"
              bind:value={draft.slug}
              placeholder={articleSlug(draft.title) || 'made-from-the-title'}
              onblur={() => (draft.slug = articleSlug(draft.slug))}
            />
          </div>
          {#if status === 'published'}
            <span class="admin-hint">Changing this breaks links that were already shared.</span>
          {/if}
        </label>
        {#if data.isAdmin}
          <div class="space-y-1" role="group" aria-labelledby="article-author-label">
            <span class="admin-label" id="article-author-label">Author</span>
            <CustomSelect
              options={authorOptions}
              bind:value={draft.authorId}
              placeholder="Choose an author"
              searchable
            />
            <span class="admin-hint">The name shown on the article and in the Discord post.</span>
          </div>
          <label class="ed-check">
            <input type="checkbox" bind:checked={draft.pinned} />
            Pin to the top of Articles and the home-page sidebar
          </label>
        {/if}
      </div>

      <div class="ed-cover">
        <span class="admin-label">Cover image <span class="ed-optional">(optional)</span></span>
        {#if coverUrl}
          <div class="ed-cover-frame">
            <img src={coverUrl} alt="Cover" />
            <button
              type="button"
              class="ed-cover-remove"
              title="Remove cover"
              onclick={removeCover}
            >
              <X size={14} />
            </button>
          </div>
          <button
            type="button"
            class="admin-btn admin-btn-sm admin-btn-neutral ed-inline-btn"
            onclick={() => coverInput?.click()}
          >
            <Upload size={14} /> Replace
          </button>
        {:else}
          <button type="button" class="ed-cover-empty" onclick={() => coverInput?.click()}>
            <ImagePlus size={22} />
            <span>Add a cover</span>
            <span class="ed-cover-hint">Wide images (16:9) look best</span>
          </button>
        {/if}
        <input
          bind:this={coverInput}
          type="file"
          accept={ARTICLE_IMAGE_TYPES.join(',')}
          class="hidden"
          onchange={onCoverPicked}
        />
      </div>
    </section>

    <!-- Body -->
    <section class="admin-card ed-body-card">
      <div class="ed-tools">
        <div class="ed-tool-groups">
          {#each tools as group, g (g)}
            <div class="ed-tool-group">
              {#each group as tool (tool.label)}
                <button
                  type="button"
                  class="ed-tool"
                  title={tool.shortcut ? `${tool.label} (${tool.shortcut})` : tool.label}
                  aria-label={tool.label}
                  disabled={mode === 'preview'}
                  onmousedown={(e) => e.preventDefault()}
                  onclick={tool.run}
                >
                  <tool.icon size={16} />
                </button>
              {/each}
            </div>
          {/each}
        </div>
        <div class="ed-modes" role="tablist" aria-label="Editor view">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'write'}
            class="ed-mode"
            class:ed-mode-on={mode === 'write'}
            onclick={() => (mode = 'write')}><PenLine size={14} /> Write</button
          >
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'split'}
            class="ed-mode ed-mode-split"
            class:ed-mode-on={mode === 'split'}
            onclick={() => (mode = 'split')}><Columns2 size={14} /> Side by side</button
          >
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'preview'}
            class="ed-mode"
            class:ed-mode-on={mode === 'preview'}
            onclick={() => (mode = 'preview')}><Eye size={14} /> Preview</button
          >
        </div>
      </div>

      {#if colorsOpen && mode !== 'preview'}
        <div class="ed-panel ed-colors" role="group" aria-label="Text colour">
          {#each CONTENT_COLORS as c (c)}
            <button
              type="button"
              class="ed-swatch"
              style:background={CONTENT_COLOR_VALUES[c]}
              title={c}
              aria-label="Colour {c}"
              onmousedown={(e) => e.preventDefault()}
              onclick={() => color(c)}
            ></button>
          {/each}
          <button
            type="button"
            class="admin-btn admin-btn-sm ed-inline-btn"
            onmousedown={(e) => e.preventDefault()}
            onclick={() => color(null)}>No colour</button
          >
        </div>
      {/if}

      {#if panel}
        <form class="ed-panel" onsubmit={submitPanel}>
          {#if panel === 'image'}
            <button
              type="button"
              class="admin-btn admin-btn-sm admin-btn-primary ed-inline-btn"
              onclick={() => imageInput?.click()}
            >
              <Upload size={14} /> Upload from your computer
            </button>
            <span class="ed-panel-or">or paste an address</span>
          {/if}
          <!-- svelte-ignore a11y_autofocus -->
          <input
            class="admin-input ed-panel-url"
            bind:value={panelUrl}
            placeholder={panel === 'clip'
              ? 'https://youtu.be/…, https://clips.twitch.tv/…, https://streamable.com/…'
              : panel === 'image'
                ? 'https://…/image.png'
                : 'https://… or /matches'}
            autofocus={panel !== 'image'}
            onkeydown={(e) => e.key === 'Escape' && closePanel()}
          />
          {#if panel !== 'clip'}
            <input
              class="admin-input ed-panel-text"
              bind:value={panelText}
              placeholder={panel === 'link' ? 'Text to show (optional)' : 'Caption (optional)'}
              onkeydown={(e) => e.key === 'Escape' && closePanel()}
            />
          {/if}
          <button
            type="submit"
            class="admin-btn admin-btn-sm admin-btn-accent ed-inline-btn"
            disabled={!panelUrlValid}
          >
            Insert
          </button>
          <button
            type="button"
            class="ed-tool"
            title="Cancel"
            aria-label="Cancel"
            onclick={() => closePanel()}><X size={16} /></button
          >
          {#if panel === 'clip' && panelUrl.trim()}
            <p class="ed-panel-note">
              {clipEmbed
                ? `${clipEmbed.providerLabel} clip: it will play right in the article.`
                : 'Not a YouTube, Twitch or Streamable link, so it will show as a regular link.'}
            </p>
          {:else if panel === 'image'}
            <p class="ed-panel-note">
              You can also paste a screenshot or drag images straight into the text box.
            </p>
          {/if}
          <input
            bind:this={imageInput}
            type="file"
            accept={ARTICLE_IMAGE_TYPES.join(',')}
            multiple
            class="hidden"
            onchange={onImagePicked}
          />
        </form>
      {/if}

      <div class="ed-panes" class:ed-panes-split={mode === 'split'}>
        {#if mode !== 'preview'}
          <div class="ed-write" class:ed-write-drop={dragging}>
            <textarea
              bind:this={textarea}
              bind:value={draft.body}
              class="ed-textarea"
              maxlength={ARTICLE_LIMITS.body}
              placeholder={BODY_PLACEHOLDER}
              onkeydown={onBodyKeydown}
              onpaste={onPaste}
              ondragover={onDragOver}
              ondragleave={() => (dragging = false)}
              ondrop={onDrop}></textarea>
            {#if dragging}<div class="ed-drop-hint">Drop images to add them here</div>{/if}
          </div>
        {/if}
        {#if mode !== 'write'}
          <div class="ed-preview">
            <span class="ed-preview-label">Preview</span>
            {#if draft.title}<h2 class="ed-preview-title">{draft.title}</h2>{/if}
            {#if coverUrl}<img src={coverUrl} alt="" class="ed-preview-cover" />{/if}
            {#if draft.body.trim()}
              <ContentBody body={draft.body} />
            {:else}
              <p class="admin-hint">Nothing written yet.</p>
            {/if}
          </div>
        {/if}
      </div>

      <div class="ed-foot">
        <span>{words} {words === 1 ? 'word' : 'words'} · {readingMinutes(draft.body)} min read</span
        >
        <button type="button" class="ed-help-toggle" onclick={() => (showHelp = !showHelp)}>
          {#if showHelp}<ChevronDown size={14} />{:else}<ChevronRight size={14} />{/if}
          Formatting guide
        </button>
      </div>
      {#if showHelp}
        <dl class="ed-help">
          {#each FORMAT_HELP as [syntax, meaning] (syntax)}
            <dt><code>{syntax}</code></dt>
            <dd>{meaning}</dd>
          {/each}
        </dl>
      {/if}
    </section>

    {#if !isNew}
      <div class="flex justify-end">
        <button
          type="button"
          class="admin-btn admin-btn-sm admin-btn-danger ed-inline-btn"
          disabled={busy !== null}
          onclick={remove}
        >
          {#if busy === 'delete'}<Loader2 size={14} class="animate-spin" />{:else}<Trash2
              size={14}
            />{/if}
          Delete article
        </button>
      </div>
    {/if}
  </div>
</PageContainer>

<style src="./page.css"></style>
