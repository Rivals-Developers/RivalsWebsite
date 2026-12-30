<script lang="ts">
  import { scrimsEnabled } from '#lib/scrims/enabled.ts'
  import { page } from '$app/state'
  import { afterNavigate, refreshAll } from '$app/navigation'
  import { resolve } from '$app/paths'
  import {
    Menu,
    X,
    LogIn,
    LogOut,
    BookOpen,
    Calculator,
    Trophy,
    BarChart3,
    Calendar,
    CalendarClock,
    ChevronDown,
    HelpCircle,
    User,
    Target,
    ClipboardList,
    Award,
    PenLine,
    UserCog,
    Bug,
    Search,
    Shield,
    Newspaper,
    Swords,
    UserPlus,
    Puzzle,
  } from '@lucide/svelte'
  import DiscordIcon from '#lib/components/icons/DiscordIcon.svelte'
  import NotificationBell from '#lib/components/NotificationBell.svelte'
  import { prefetchSearchIndex } from '#lib/search-index.ts'
  import { searchPalette } from '#lib/stores/search.svelte.ts'
  import { bugReport } from '#lib/stores/bug-report.svelte.ts'
  import rivalsLogo from '#lib/assets/rivals_logo_small.webp'

  const DISCORD_URL = 'https://discord.gg/JpTYg2662C'

  let isMobileMenuOpen = $state(false)
  /** Which desktop dropdown is open: a group label, 'account', or none. */
  let openMenu = $state<string | null>(null)
  let navEl: HTMLElement | undefined = $state()

  function openSearch() {
    closeMenus()
    searchPalette.open = true
  }

  // Most visits never search, so the palette loads on first use (or on hover, ahead of it).
  let SearchPalette = $state.raw<
    (typeof import('#lib/components/SearchPalette.svelte'))['default'] | null
  >(null)

  function loadSearchPalette() {
    if (SearchPalette) return
    import('#lib/components/SearchPalette.svelte').then(
      (module) => (SearchPalette = module.default),
      // Closed again, so the next click retries.
      () => (searchPalette.open = false)
    )
  }

  function warmSearch() {
    loadSearchPalette()
    prefetchSearchIndex().catch(() => {})
  }

  $effect(() => {
    if (searchPalette.open) loadSearchPalette()
  })

  function isTypingTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false
    return target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)
  }

  function onSearchShortcut(event: KeyboardEvent) {
    if (searchPalette.open) return
    const isShortcut =
      ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') ||
      (event.key === '/' && !isTypingTarget(event.target))
    if (isShortcut) {
      event.preventDefault()
      searchPalette.open = true
    }
  }

  const user = $derived(page.data.user)
  const navProfileId = $derived(page.data.navProfileId ?? null)
  const isAdmin = $derived(user?.role === 'admin')
  const isWriter = $derived(isAdmin || user?.role === 'writer')
  const hasActivePickem = $derived(page.data.hasActivePickem ?? false)
  // While an external event is the active season, hide the Rivals-only tabs
  // (Rulebook, FAQ, Signup) — that event hosts them elsewhere.
  const isExternalSeason = $derived(page.data.activeSeasonKind === 'external')
  // Signups for the next season can open while an external event is active, so
  // the Signup button follows the signup season instead.
  const signupsOpen = $derived(page.data.signupsOpen ?? false)
  // The Calculator appears once the signup season's calculator opens
  // (scheduled or opened by hand on the admin Seasons tab).
  const calculatorOpen = $derived(page.data.calculatorOpen ?? false)
  // Rulebook and FAQ stay out of the nav until an admin publishes them.
  const rulebookPublished = $derived(page.data.rulebookPublished ?? false)
  const faqPublished = $derived(page.data.faqPublished ?? false)
  // Articles appear once the first one is published.
  const articlesPublished = $derived(page.data.articlesPublished ?? false)
  const unreadNotifications = $derived(page.data.unreadNotifications ?? 0)
  const adminQueue = $derived(page.data.adminQueue ?? [])
  /** The signed-in player's team this season. */
  const viewerTeam = $derived(user ? (page.data.viewerTeam ?? null) : null)

  type NavHref =
    | '/'
    | '/articles'
    | '/matches'
    | '/events'
    | '/faq'
    | '/hall-of-fame'
    | '/leaderboard'
    | '/pickems'
    | '/rivalsdle'
    | '/rulebook'
    | '/scrims'
    | '/signup'
    | '/stats'
    | '/subs'
    | '/team-balance'
    | '/teams'
    | '/account'
    | '/admin'
    | '/write'

  type NavItem = { href: NavHref; label: string; icon: typeof Trophy }
  type NavGroup = { label: string; items: NavItem[] }

  /**
   * Main navigation. Matches stands alone; everything else sits in a group.
   * A group with one item renders as a plain link, and an empty one is dropped.
   */
  const navGroups = $derived.by<NavGroup[]>(() => {
    // Things a member does: find a scrim, find a sub, make picks.
    const play: NavItem[] = [
      ...(scrimsEnabled() ? [{ href: '/scrims' as NavHref, label: 'Scrims', icon: Swords }] : []),
      { href: '/subs', label: 'Subs', icon: UserPlus },
      ...(hasActivePickem
        ? [{ href: '/pickems' as NavHref, label: 'Predictions', icon: Target }]
        : []),
    ]
    // Things anyone looks up.
    const standings: NavItem[] = [
      { href: '/leaderboard', label: 'Leaderboard', icon: Trophy },
      { href: '/stats', label: 'Stats', icon: BarChart3 },
    ]
    const community: NavItem[] = [
      { href: '/events', label: 'Events', icon: CalendarClock },
      { href: '/hall-of-fame', label: 'Hall of Fame', icon: Award },
      ...(articlesPublished
        ? [{ href: '/articles' as NavHref, label: 'Articles', icon: Newspaper }]
        : []),
      { href: '/rivalsdle', label: 'Rivalsdle', icon: Puzzle },
    ]
    const info: NavItem[] = [
      ...(!isExternalSeason && rulebookPublished
        ? [{ href: '/rulebook' as NavHref, label: 'Rulebook', icon: BookOpen }]
        : []),
      ...(calculatorOpen
        ? [{ href: '/team-balance' as NavHref, label: 'Calculator', icon: Calculator }]
        : []),
      ...(!isExternalSeason && faqPublished
        ? [{ href: '/faq' as NavHref, label: 'FAQ', icon: HelpCircle }]
        : []),
      // While signups are closed the page still explains the next season, so it
      // stays reachable here; once they open it moves to the Sign up button.
      ...(!isExternalSeason && !signupsOpen
        ? [{ href: '/signup' as NavHref, label: 'Signup', icon: ClipboardList }]
        : []),
    ]
    const groups: NavGroup[] = [
      { label: 'Matches', items: [{ href: '/matches', label: 'Matches', icon: Calendar }] },
      { label: 'Standings', items: standings },
      { label: 'Play', items: play },
      { label: 'Community', items: community },
      { label: 'Info', items: info },
    ]
    return groups.filter((group) => group.items.length > 0)
  })

  /** Signed-in items, gathered under the account button. */
  const accountItems = $derived.by<NavItem[]>(() => {
    const items: NavItem[] = []
    if (user) items.push({ href: '/account', label: 'Account', icon: User })
    if (isWriter) items.push({ href: '/write', label: 'Write', icon: PenLine })
    if (isAdmin) items.push({ href: '/admin', label: 'Admin', icon: UserCog })
    return items
  })

  const accountName = $derived(user?.discord_username || user?.name || 'Account')

  function handleLogin() {
    window.location.href = '/auth/login'
  }

  async function handleLogout() {
    closeMenus()
    await window.fetch('/auth/logout')
    await refreshAll()
  }

  function isPathActive(href: string) {
    const path = page.url.pathname
    if (href === '/') return path === '/'
    // A linked account's /account redirects to its own player page.
    if (href === '/account' && navProfileId && path === `/players/${navProfileId}`) return true
    return path === href || path.startsWith(`${href}/`)
  }

  function isGroupActive(group: NavGroup) {
    return group.items.some((item) => isPathActive(item.href))
  }

  function toggleMenu(name: string) {
    openMenu = openMenu === name ? null : name
  }

  function closeMenus() {
    openMenu = null
    isMobileMenuOpen = false
  }

  function onWindowClick(event: MouseEvent) {
    if (openMenu && navEl && !navEl.contains(event.target as Node)) openMenu = null
  }

  function onWindowKeydown(event: KeyboardEvent) {
    if (event.key === 'Escape' && (openMenu || isMobileMenuOpen)) closeMenus()
  }

  // Any navigation (a link, the back button) closes whatever is open.
  afterNavigate(() => closeMenus())

  // Keep the page behind the phone menu from scrolling while it is open.
  $effect(() => {
    if (!isMobileMenuOpen) return
    const root = document.documentElement
    const previous = root.style.overflow
    root.style.overflow = 'hidden'
    root.dataset.menuOpen = ''
    return () => {
      root.style.overflow = previous
      delete root.dataset.menuOpen
    }
  })
</script>

<svelte:window
  onclick={onWindowClick}
  onkeydown={(event) => {
    onWindowKeydown(event)
    onSearchShortcut(event)
  }}
/>

<nav class="site-nav" bind:this={navEl}>
  <div class="nav-inner">
    <a href={resolve('/')} class="brand">
      <img src={rivalsLogo} alt="Rivals logo" class="brand-logo" width="32" height="32" />
      <span class="brand-name">Rivals</span>
    </a>

    <!-- Desktop navigation -->
    <ul class="nav-links">
      {#each navGroups as group (group.label)}
        <li class="nav-item">
          {#if group.items.length === 1}
            {const item = $derived(group.items[0])}
            <a
              href={resolve(item.href)}
              class={['nav-link', { 'nav-link-active': isPathActive(item.href) }]}
              aria-current={isPathActive(item.href) ? 'page' : undefined}
            >
              {item.label}
            </a>
          {:else}
            <button
              type="button"
              class={[
                'nav-link nav-trigger',
                {
                  'nav-link-active': isGroupActive(group),
                  'nav-trigger-open': openMenu === group.label,
                },
              ]}
              aria-expanded={openMenu === group.label}
              aria-haspopup="true"
              onclick={() => toggleMenu(group.label)}
            >
              {group.label}
              <ChevronDown class="nav-chevron h-3.5 w-3.5" />
            </button>
            {#if openMenu === group.label}
              <ul class="dropdown">
                {#each group.items as item (item.href)}
                  {const Icon = $derived(item.icon)}
                  <li>
                    <a
                      href={resolve(item.href)}
                      class={['dropdown-link', { 'dropdown-link-active': isPathActive(item.href) }]}
                      aria-current={isPathActive(item.href) ? 'page' : undefined}
                    >
                      <Icon class="h-4 w-4" />
                      <span>{item.label}</span>
                    </a>
                  </li>
                {/each}
              </ul>
            {/if}
          {/if}
        </li>
      {/each}
      {#if signupsOpen}
        <li class="nav-item">
          <a
            href={resolve('/signup')}
            class={['nav-link', { 'nav-link-active': isPathActive('/signup') }]}
            aria-current={isPathActive('/signup') ? 'page' : undefined}
          >
            Signup
          </a>
        </li>
      {/if}
    </ul>

    <div class="nav-utility">
      <button
        type="button"
        class="icon-btn"
        title="Search (Ctrl K)"
        aria-label="Search players and teams"
        onclick={openSearch}
        onmouseenter={warmSearch}
        onfocus={warmSearch}
        ontouchstart={warmSearch}
      >
        <Search class="h-5 w-5" />
      </button>

      <a
        href={DISCORD_URL}
        target="_blank"
        rel="noopener noreferrer"
        class="icon-btn desktop-only"
        title="Discord"
        aria-label="Discord"
      >
        <DiscordIcon size={19} />
      </a>

      {#if user}
        <NotificationBell initialUnread={unreadNotifications} initialAdminQueue={adminQueue} />

        <div class="nav-item desktop-only">
          <button
            type="button"
            class={[
              'account-btn',
              {
                'account-btn-active':
                  accountItems.some((item) => isPathActive(item.href)) ||
                  (viewerTeam && isPathActive(`/teams/${viewerTeam.id}`)),
              },
            ]}
            aria-label="Account menu"
            aria-expanded={openMenu === 'account'}
            aria-haspopup="true"
            onclick={() => toggleMenu('account')}
          >
            {#if user.picture}
              <img src={user.picture} alt="" class="account-avatar" referrerpolicy="no-referrer" />
            {:else}
              <User class="h-5 w-5" />
            {/if}
          </button>
          {#if openMenu === 'account'}
            <ul class="dropdown dropdown-right">
              <li class="dropdown-heading">{accountName}</li>
              {#if viewerTeam}
                <li>
                  <a
                    href={resolve('/teams/[id]', { id: viewerTeam.id })}
                    class={[
                      'dropdown-link',
                      { 'dropdown-link-active': isPathActive(`/teams/${viewerTeam.id}`) },
                    ]}
                    aria-current={isPathActive(`/teams/${viewerTeam.id}`) ? 'page' : undefined}
                  >
                    {#if viewerTeam.logo_url}
                      <img src={viewerTeam.logo_url} alt="" class="team-logo h-4 w-4" />
                    {:else}
                      <Shield class="h-4 w-4 shrink-0" />
                    {/if}
                    <span>Team</span>
                  </a>
                </li>
              {/if}
              {#each accountItems as item (item.href)}
                {const Icon = $derived(item.icon)}
                <li>
                  <a
                    href={resolve(item.href)}
                    class={['dropdown-link', { 'dropdown-link-active': isPathActive(item.href) }]}
                  >
                    <Icon class="h-4 w-4" />
                    <span>{item.label}</span>
                  </a>
                </li>
              {/each}
              <li class="dropdown-divider" role="separator"></li>
              <li>
                <button type="button" class="dropdown-link" onclick={handleLogout}>
                  <LogOut class="h-4 w-4" />
                  <span>Log out</span>
                </button>
              </li>
            </ul>
          {/if}
        </div>
      {:else}
        <button
          type="button"
          class="signin-btn desktop-only"
          title="Sign in"
          aria-label="Sign in"
          onclick={handleLogin}
        >
          <LogIn class="h-4 w-4" />
          <span class="signin-label">Sign in</span>
        </button>
      {/if}

      <button
        type="button"
        class="icon-btn mobile-menu-toggle"
        aria-label={isMobileMenuOpen ? 'Close menu' : 'Open menu'}
        aria-expanded={isMobileMenuOpen}
        aria-controls="mobile-menu"
        onclick={() => {
          openMenu = null
          isMobileMenuOpen = !isMobileMenuOpen
        }}
      >
        {#if isMobileMenuOpen}
          <X class="h-6 w-6" />
        {:else}
          <Menu class="h-6 w-6" />
        {/if}
      </button>
    </div>
  </div>
</nav>

<!-- Phone menu: a panel that slides over the page, below the sticky header. -->
{#if isMobileMenuOpen}
  <button
    type="button"
    class="mobile-backdrop"
    aria-label="Close menu"
    tabindex="-1"
    onclick={closeMenus}
  ></button>
  <div id="mobile-menu" class="mobile-panel" role="dialog" aria-modal="true" aria-label="Menu">
    <div class="mobile-account">
      {#if user}
        <div class="mobile-account-head">
          {#if user.picture}
            <img src={user.picture} alt="" class="account-avatar" referrerpolicy="no-referrer" />
          {:else}
            <span class="mobile-account-icon"><User class="h-5 w-5" /></span>
          {/if}
          <span class="mobile-account-name">{accountName}</span>
        </div>
        <ul class="mobile-list">
          {#if viewerTeam}
            <li>
              <a
                href={resolve('/teams/[id]', { id: viewerTeam.id })}
                class={[
                  'mobile-link',
                  { 'mobile-link-active': isPathActive(`/teams/${viewerTeam.id}`) },
                ]}
                aria-current={isPathActive(`/teams/${viewerTeam.id}`) ? 'page' : undefined}
              >
                {#if viewerTeam.logo_url}
                  <img src={viewerTeam.logo_url} alt="" class="team-logo h-5 w-5" />
                {:else}
                  <Shield class="h-5 w-5 shrink-0" />
                {/if}
                <span>Team</span>
              </a>
            </li>
          {/if}
          {#each accountItems as item (item.href)}
            {const Icon = $derived(item.icon)}
            <li>
              <a
                href={resolve(item.href)}
                class={['mobile-link', { 'mobile-link-active': isPathActive(item.href) }]}
              >
                <Icon class="h-5 w-5" />
                <span>{item.label}</span>
              </a>
            </li>
          {/each}
        </ul>
      {:else}
        <button type="button" class="mobile-cta" onclick={handleLogin}>
          <LogIn class="h-5 w-5" />
          <span>Sign in</span>
        </button>
      {/if}
      {#if signupsOpen}
        <a href={resolve('/signup')} class="mobile-cta mobile-cta-signup">
          <ClipboardList class="h-5 w-5" />
          <span>Sign up for the season</span>
        </a>
      {/if}
    </div>

    {#each navGroups as group (group.label)}
      <section class="mobile-group">
        {#if group.items.length > 1}
          <h2 class="mobile-group-heading">{group.label}</h2>
        {/if}
        <ul class="mobile-list">
          {#each group.items as item (item.href)}
            {const Icon = $derived(item.icon)}
            <li>
              <a
                href={resolve(item.href)}
                class={['mobile-link', { 'mobile-link-active': isPathActive(item.href) }]}
                aria-current={isPathActive(item.href) ? 'page' : undefined}
              >
                <Icon class="h-5 w-5" />
                <span>{item.label}</span>
              </a>
            </li>
          {/each}
        </ul>
      </section>
    {/each}

    <section class="mobile-group">
      <ul class="mobile-list">
        <li>
          <a href={DISCORD_URL} target="_blank" rel="noopener noreferrer" class="mobile-link">
            <DiscordIcon size={19} />
            <span>Discord</span>
          </a>
        </li>
        <li>
          <button
            type="button"
            class="mobile-link"
            onclick={() => {
              closeMenus()
              bugReport.open = true
            }}
          >
            <Bug class="h-5 w-5" />
            <span>Report a bug</span>
          </button>
        </li>
        {#if user}
          <li>
            <button type="button" class="mobile-link" onclick={handleLogout}>
              <LogOut class="h-5 w-5" />
              <span>Log out</span>
            </button>
          </li>
        {/if}
      </ul>
    </section>
  </div>
{/if}

{#if SearchPalette}
  <SearchPalette bind:open={searchPalette.open} />
{/if}

<style src="./Header.css"></style>
