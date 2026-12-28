<!-- Dev-only mockups of theme ideas for the public pages. Nothing here is wired to real data. -->
<script lang="ts">
  import '#lib/styles/barlow.css'
  let { data } = $props()

  const textures = ['none', 'grid', 'dots', 'hatch', 'noise'] as const
  let texture = $state<(typeof textures)[number]>('grid')
  const textureNote: Record<(typeof textures)[number], string> = {
    none: 'What the site does today: flat purple with two soft color glows.',
    grid: 'A fine 32px grid, faded out toward the edges. Reads as a tactical or map overlay.',
    dots: 'A dot matrix. Quieter than the grid; feels like a broadcast screen.',
    hatch: 'Diagonal hatching. Angular and sporty; pairs well with clipped corners.',
    noise: 'Film grain. No pattern at all, just takes the "flat digital" edge off the purple.',
  }
</script>

<svelte:head><title>Theme ideas (dev)</title></svelte:head>

<div class="ideas">
  <header class="intro">
    <h1>Theme ideas</h1>
    <p>Mockups only. Fake data, real site fonts and colors. Nothing moves.</p>
  </header>

  <!-- 1. TEXTURES ------------------------------------------------------------ -->
  <section id="textures">
    <h2>1 · Background texture</h2>
    <p class="lede">Pick a texture; it applies to all three pages below.</p>
    <div class="seg" role="group" aria-label="Texture">
      {#each textures as t (t)}
        <button class={{ on: texture === t }} onclick={() => (texture = t)}>{t}</button>
      {/each}
    </div>
    <p class="note">{textureNote[texture]}</p>

    <div class="pages">
      <!-- Scrims -->
      <div class="mini tex-{texture}">
        <div class="mini-nav"><span class="logo-dot"></span>Rivals</div>
        <div class="mini-body">
          <h3 class="mini-title">Scrim finder</h3>
          <div class="day today-day">Today <span>Fri, Dec 18</span></div>
          <div class="scard">
            <div class="stime">9:00 PM<small>to 10:00 PM CT</small></div>
            <div class="sbody"><b>Power Team</b><span class="chip">Any map</span></div>
          </div>
          <div class="day">Sat, Dec 19</div>
          <div class="scard">
            <div class="stime">5:00 PM<small>to 6:00 PM CT</small></div>
            <div class="sbody"><b>FXRE Team</b><span class="chip">Any map</span></div>
          </div>
        </div>
      </div>

      <!-- Leaderboard -->
      <div class="mini tex-{texture}">
        <div class="mini-nav"><span class="logo-dot"></span>Rivals</div>
        <div class="mini-body">
          <h3 class="mini-title">Leaderboard</h3>
          <div class="lb">
            {#each [['1', 'Kairo', '1.42', '287'], ['2', 'vexx', '1.31', '264'], ['3', 'Mabel', '1.28', '251'], ['4', 'Dune', '1.19', '240'], ['5', 'tofu', '1.15', '233']] as row (row[0])}
              <div class="tr">
                <span class="rk">{row[0]}</span><span>{row[1]}</span><span class="n">{row[2]}</span
                ><span class="n">{row[3]}</span>
              </div>
            {/each}
          </div>
        </div>
      </div>

      <!-- Team page -->
      <div class="mini tex-{texture}">
        <div class="mini-nav"><span class="logo-dot"></span>Rivals</div>
        <div class="mini-body">
          <div class="team-head">
            <span class="badge" style:--c="#3498db">FXR</span>
            <div>
              <h3 class="mini-title">FXRE Team</h3>
              <small>Season 5 · 4–1</small>
            </div>
          </div>
          <div class="roster">
            {#each ['Kairo', 'vexx', 'Mabel', 'Dune', 'tofu'] as p (p)}
              <div class="rrow">{p}<span>Immortal 1</span></div>
            {/each}
          </div>
        </div>
      </div>
    </div>
  </section>

  <!-- 2. BANNER STRIP -------------------------------------------------------- -->
  <section id="banner">
    <h2>2 · Banner strip</h2>
    <p class="lede">
      A short band across the top of a page, holding the title. Today the title sits straight on the
      background; the banner gives each page its own header.
    </p>

    <p class="label">Today</p>
    <div class="banner-today">
      <h3>Scrim finder</h3>
      <p>Open windows from league teams. Pick a start time and how many hours you want.</p>
    </div>

    <p class="label">A · Map art, darkened, title on top</p>
    <div class="banner img" style:--img="url({data.banners.scrims})">
      <div class="banner-inner">
        <span class="eyebrow">Season 5 · Week 3</span>
        <h3>Scrim finder</h3>
        <p>Open windows from league teams. Times are Central.</p>
      </div>
    </div>

    <p class="label">B · No image: accent gradient + hatch, with a stat on the right</p>
    <div class="banner plain">
      <div class="banner-inner">
        <span class="eyebrow">Season 5 · Week 3</span>
        <h3>Leaderboard</h3>
      </div>
      <div class="banner-stat"><b>212</b><span>players ranked</span></div>
    </div>

    <p class="label">C · Thin strip (about half the height), map art at one edge only</p>
    <div class="banner thin" style:--img="url({data.banners.matches})">
      <h3>Matches</h3>
      <span class="eyebrow">Week 3 · 8 matches</span>
    </div>
  </section>

  <!-- 3. CLIPPED CORNERS + DISPLAY FONT -------------------------------------- -->
  <section id="corners">
    <h2>3 · Clipped corners and display font</h2>
    <p class="lede">
      Left: how it looks today. Right: one corner cut at an angle, and short labels set in the
      display font (Nippo) in capitals with wider spacing. Used on a few elements, not everything.
    </p>

    <div class="compare">
      <div class="col">
        <p class="label">Today</p>
        <div class="row">
          <button class="b-now primary">Sign in to offer</button>
          <button class="b-now">Any map</button>
        </div>
        <div class="day-now">Sat, Dec 19 <span>3 open</span></div>
        <div class="card-now">
          <b>Power Team</b>
          <p>"Two maps if you are able to"</p>
        </div>
        <div class="row">
          <span class="tag-now">Live</span><span class="tag-now">Bo3</span><span class="tag-now"
            >Week 3</span
          >
        </div>
        <div class="num-now"><b>1.42</b><span>Rating</span></div>
      </div>

      <div class="col">
        <p class="label">Clipped + display</p>
        <div class="row">
          <button class="b-cut primary">Sign in to offer</button>
          <button class="b-cut">Any map</button>
        </div>
        <div class="day-cut">SAT · DEC 19 <span>3 OPEN</span></div>
        <div class="card-cut">
          <div class="card-cut-in">
            <b>Power Team</b>
            <p>"Two maps if you are able to"</p>
          </div>
        </div>
        <div class="row">
          <span class="tag-cut live">LIVE</span><span class="tag-cut">BO3</span><span
            class="tag-cut">WEEK 3</span
          >
        </div>
        <div class="num-cut"><b>1.42</b><span>RATING</span></div>
      </div>
    </div>
  </section>

  <!-- 5. TODAY EMPHASIS ------------------------------------------------------ -->
  <section id="today">
    <h2>5 · Today emphasis</h2>
    <p class="lede">
      Teal bar on the day header, a teal edge on today's cards, and a time column tinted teal. No
      pulsing.
    </p>
    <div class="today-demo">
      <div class="t-day">
        <span class="t-chip">TODAY</span> Fri, Dec 18 <span class="t-count">1 open</span>
      </div>
      <div class="t-card is-today">
        <div class="t-time">9:00 PM<small>to 10:00 PM CT</small></div>
        <div class="t-body"><b>Power Team</b><small>Starts in 2 h 40 min</small></div>
      </div>
      <div class="t-day later">Sat, Dec 19 <span class="t-count">3 open</span></div>
      <div class="t-card">
        <div class="t-time">5:00 PM<small>to 6:00 PM CT</small></div>
        <div class="t-body"><b>FXRE Team</b></div>
      </div>
    </div>
  </section>

  <!-- 6. EMPTY SPACE --------------------------------------------------------- -->
  <section id="empty">
    <h2>6 · Empty and quiet states</h2>
    <p class="lede">Three cases the scrim board can hit, and the same treatment for other pages.</p>
    <div class="empties">
      <div class="empty">
        <p class="label">Nothing posted at all</p>
        <div class="empty-box">
          <span class="watermark">NO SCRIMS</span>
          <svg class="crosshair" viewBox="0 0 48 48" aria-hidden="true">
            <circle cx="24" cy="24" r="14"></circle><path d="M24 2v12M24 34v12M2 24h12M34 24h12"
            ></path>
          </svg>
          <b>The board is clear</b>
          <p>No team has posted an open window yet. Captains can post one in under a minute.</p>
          <button class="b-cut primary">Post a window</button>
        </div>
      </div>

      <div class="empty">
        <p class="label">Quiet day in the list</p>
        <div class="quiet-day">
          <div class="day-now">Sun, Dec 20 <span>0 open</span></div>
          <div class="quiet-row">
            <span>Nothing on Sunday yet.</span>
            <a href="#empty">Next open: Mon 7:00 PM →</a>
          </div>
        </div>
      </div>

      <div class="empty">
        <p class="label">Filters hide everything</p>
        <div class="empty-box small">
          <b>No windows match “Lotus · after 10 PM”</b>
          <p>4 windows are hidden by your filters.</p>
          <div class="row center">
            <button class="b-cut">Clear map</button><button class="b-cut">Clear time</button>
          </div>
        </div>
      </div>
    </div>
  </section>
</div>

<style>
  .ideas {
    max-width: 1180px;
    margin: 0 auto;
    padding: 2rem 1.25rem 5rem;
    color: var(--text-muted);
    font-family: var(--font-body);
  }
  .intro h1 {
    font-family: var(--font-display);
    font-size: 2rem;
    color: var(--heading);
  }
  section {
    margin-top: 3.5rem;
  }
  h2 {
    font-family: var(--font-display);
    font-size: 1.4rem;
    color: var(--heading);
    margin-bottom: 0.35rem;
  }
  .lede {
    max-width: 62ch;
    margin-bottom: 1rem;
  }
  .label {
    margin: 1.25rem 0 0.4rem;
    font-size: 0.8rem;
    font-weight: 600;
    color: var(--accent-text);
  }
  .note {
    margin: 0.6rem 0 1rem;
    font-size: 0.9rem;
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    align-items: center;
  }
  .row.center {
    justify-content: center;
  }

  /* segmented control */
  .seg {
    display: inline-flex;
    border: 1px solid var(--surface-border);
    border-radius: 8px;
    overflow: hidden;
  }
  .seg button {
    padding: 0.45rem 1rem;
    color: var(--heading);
    font-weight: 600;
    text-transform: capitalize;
    background: rgba(0, 0, 0, 0.2);
  }
  .seg button.on {
    background: var(--hover);
  }

  /* ---------- 1. mini pages + textures ---------- */
  .pages {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
    gap: 1.25rem;
  }
  .mini {
    position: relative;
    isolation: isolate;
    min-height: 360px;
    border: 1px solid var(--surface-border);
    border-radius: 12px;
    overflow: hidden;
    background:
      radial-gradient(30rem 20rem at 0% 0%, rgba(232, 121, 249, 0.1), transparent 70%),
      radial-gradient(30rem 20rem at 100% 100%, rgba(94, 234, 212, 0.07), transparent 70%),
      var(--secondary-background);
  }
  .mini::before {
    content: '';
    position: absolute;
    inset: 0;
    z-index: -1;
    pointer-events: none;
    -webkit-mask-image: radial-gradient(ellipse at 50% 30%, #000 30%, transparent 85%);
    mask-image: radial-gradient(ellipse at 50% 30%, #000 30%, transparent 85%);
  }
  .tex-grid::before {
    background-image:
      linear-gradient(rgba(236, 228, 248, 0.05) 1px, transparent 1px),
      linear-gradient(90deg, rgba(236, 228, 248, 0.05) 1px, transparent 1px);
    background-size: 32px 32px;
  }
  .tex-dots::before {
    background-image: radial-gradient(rgba(236, 228, 248, 0.13) 1px, transparent 1.6px);
    background-size: 16px 16px;
  }
  .tex-hatch::before {
    background-image: repeating-linear-gradient(
      135deg,
      rgba(236, 228, 248, 0.035) 0 2px,
      transparent 2px 14px
    );
  }
  .tex-noise::before {
    -webkit-mask-image: none;
    mask-image: none;
    opacity: 0.16;
    background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='160'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.9' numOctaves='2' stitchTiles='stitch'/%3E%3CfeColorMatrix values='0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 0 0 0 0.6 0'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E");
  }
  .mini-nav {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.6rem 0.9rem;
    background: rgba(10, 8, 20, 0.75);
    font-family: var(--font-display);
    color: var(--heading);
    font-size: 0.85rem;
  }
  .logo-dot {
    width: 18px;
    height: 18px;
    border-radius: 4px;
    background: linear-gradient(135deg, #e879f9, #784391);
  }
  .mini-body {
    padding: 1rem;
  }
  .mini-title {
    font-family: var(--font-display);
    font-size: 1.15rem;
    color: var(--heading);
    margin-bottom: 0.6rem;
  }
  .day {
    display: flex;
    gap: 0.4rem;
    padding: 0.4rem 0.6rem;
    margin: 0.5rem 0 0.4rem;
    background: rgba(10, 8, 20, 0.55);
    border-radius: 6px;
    font-family: var(--font-display);
    font-size: 0.8rem;
    color: var(--heading);
  }
  .day.today-day {
    color: var(--teal);
  }
  .day.today-day span {
    color: var(--heading);
  }
  .scard {
    display: flex;
    border: 1px solid var(--surface-border);
    border-radius: 10px;
    background: var(--surface);
    overflow: hidden;
  }
  .stime {
    padding: 0.6rem;
    border-right: 1px solid var(--surface-border);
    font-family: var(--font-display);
    color: var(--heading);
    font-size: 0.95rem;
    min-width: 6.5rem;
  }
  .stime small,
  .t-time small {
    display: block;
    font-size: 0.65rem;
    color: var(--text-muted);
  }
  .sbody {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 0.35rem;
    padding: 0.6rem;
    color: var(--heading);
    font-size: 0.85rem;
  }
  .chip {
    font-size: 0.7rem;
    padding: 0.15rem 0.45rem;
    border-radius: 4px;
    background: rgba(236, 228, 248, 0.08);
  }
  .lb {
    border: 1px solid var(--surface-border);
    border-radius: 10px;
    background: var(--surface);
    overflow: hidden;
  }
  .tr {
    display: grid;
    grid-template-columns: 2rem 1fr 3rem 3rem;
    padding: 0.5rem 0.75rem;
    font-size: 0.85rem;
    color: var(--heading);
    border-top: 1px solid rgba(255, 255, 255, 0.05);
  }
  .tr:first-child {
    border-top: none;
  }
  .rk,
  .n {
    font-family: var(--font-display);
  }
  .n {
    text-align: right;
  }
  .team-head {
    display: flex;
    gap: 0.75rem;
    align-items: center;
    margin-bottom: 0.75rem;
  }
  .team-head .mini-title {
    margin: 0;
  }
  .team-head small {
    font-size: 0.75rem;
  }
  .badge {
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    flex: none;
    font-family: var(--font-display);
    font-size: 0.7rem;
    color: #fff;
    background: color-mix(in oklab, var(--c) 55%, #1a1030);
    border: 1px solid color-mix(in oklab, var(--c) 70%, transparent);
  }
  .roster {
    border: 1px solid var(--surface-border);
    border-radius: 10px;
    background: var(--surface);
  }
  .rrow {
    display: flex;
    justify-content: space-between;
    padding: 0.5rem 0.75rem;
    color: var(--heading);
    font-size: 0.85rem;
    border-top: 1px solid rgba(255, 255, 255, 0.05);
  }
  .rrow:first-child {
    border-top: none;
  }
  .rrow span {
    color: var(--text-muted);
    font-size: 0.75rem;
  }

  /* ---------- 2. banners ---------- */
  .banner-today {
    padding: 0.5rem 0;
  }
  .banner-today h3,
  .banner h3 {
    font-family: var(--font-display);
    font-size: 1.75rem;
    color: var(--heading);
  }
  .banner {
    position: relative;
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    min-height: 150px;
    padding: 1.25rem 1.5rem;
    border-radius: 12px;
    overflow: hidden;
    border: 1px solid var(--surface-border);
  }
  .banner.img {
    background:
      linear-gradient(
        90deg,
        rgba(26, 12, 50, 0.96) 0%,
        rgba(40, 18, 70, 0.75) 45%,
        rgba(57, 32, 97, 0.35) 100%
      ),
      var(--img) center 40% / cover;
  }
  .banner.plain {
    background:
      repeating-linear-gradient(135deg, rgba(236, 228, 248, 0.04) 0 2px, transparent 2px 14px),
      linear-gradient(100deg, #2a1550 0%, #4b2477 55%, #7a2f86 100%);
  }
  .banner.thin {
    min-height: 0;
    align-items: center;
    padding: 0.85rem 1.25rem;
    background:
      linear-gradient(90deg, #2c1752 0%, #2c1752 55%, rgba(44, 23, 82, 0.2) 100%),
      var(--img) right 30% / 45% auto no-repeat,
      #2c1752;
  }
  .banner.thin h3 {
    font-size: 1.3rem;
  }
  .banner p {
    margin-top: 0.25rem;
    color: var(--heading);
    opacity: 0.85;
  }
  .eyebrow {
    font-family: var(--font-display);
    font-size: 0.75rem;
    letter-spacing: 0.12em;
    text-transform: uppercase;
    color: var(--teal-text);
  }
  .banner-stat {
    text-align: right;
  }
  .banner-stat b {
    display: block;
    font-family: var(--font-display);
    font-size: 2.25rem;
    color: var(--heading);
    line-height: 1;
  }
  .banner-stat span {
    font-size: 0.8rem;
  }

  /* ---------- 3. corners + display ---------- */
  .compare {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 2rem;
  }
  @media (max-width: 760px) {
    .compare {
      grid-template-columns: 1fr;
    }
  }
  .col {
    display: flex;
    flex-direction: column;
    gap: 0.85rem;
    padding: 1.25rem;
    border-radius: 12px;
    background: rgba(0, 0, 0, 0.12);
  }
  .col .label {
    margin-top: 0;
  }
  .b-now {
    padding: 0.5rem 1rem;
    border-radius: 6px;
    border: 1px solid rgba(236, 228, 248, 0.14);
    background: rgba(236, 228, 248, 0.08);
    color: var(--heading);
    font-weight: 600;
    font-size: 0.85rem;
  }
  .b-now.primary {
    background: var(--hover);
    border-color: var(--accent-text);
  }
  .day-now {
    display: flex;
    justify-content: space-between;
    padding: 0.55rem 0.8rem;
    border-radius: 6px;
    background: rgba(10, 8, 20, 0.55);
    font-family: var(--font-display);
    color: var(--heading);
  }
  .day-now span {
    font-size: 0.75rem;
    color: var(--text-muted);
  }
  .card-now {
    padding: 1rem;
    border-radius: 12px;
    border: 1px solid var(--surface-border);
    background: var(--surface);
    color: var(--heading);
  }
  .card-now p,
  .card-cut-in p {
    margin-top: 0.3rem;
    color: var(--text-muted);
    font-size: 0.85rem;
  }
  .tag-now {
    padding: 0.2rem 0.55rem;
    border-radius: 999px;
    font-size: 0.75rem;
    font-weight: 600;
    color: var(--heading);
    background: rgba(236, 228, 248, 0.08);
  }
  .num-now b {
    font-family: var(--font-display);
    font-size: 1.75rem;
    color: var(--heading);
    margin-right: 0.4rem;
  }

  /* clipped variants */
  .b-cut {
    padding: 0.55rem 1.15rem 0.5rem;
    clip-path: polygon(0 0, 100% 0, 100% calc(100% - 9px), calc(100% - 9px) 100%, 0 100%);
    background: rgba(236, 228, 248, 0.1);
    color: var(--heading);
    font-family: var(--font-display);
    font-size: 0.78rem;
    letter-spacing: 0.08em;
    text-transform: uppercase;
  }
  .b-cut.primary {
    background: linear-gradient(135deg, #8f4fae, #6a3485);
    box-shadow: inset 0 -2px 0 var(--accent-text);
  }
  .day-cut {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 0.55rem 0.9rem;
    clip-path: polygon(0 0, 100% 0, 100% calc(100% - 10px), calc(100% - 10px) 100%, 0 100%);
    background: linear-gradient(90deg, rgba(10, 8, 20, 0.7), rgba(10, 8, 20, 0.35));
    border-left: 3px solid var(--accent-text);
    font-family: var(--font-display);
    letter-spacing: 0.1em;
    color: var(--heading);
  }
  .day-cut span {
    font-size: 0.7rem;
    color: var(--accent-text);
  }
  /* A border on a clipped shape: an outer layer in the border color, an inner one inset by 1px. */
  .card-cut {
    padding: 1px;
    background: rgba(236, 228, 248, 0.2);
    clip-path: polygon(0 0, 100% 0, 100% calc(100% - 16px), calc(100% - 16px) 100%, 0 100%);
  }
  .card-cut-in {
    padding: 1rem;
    background: #2e1a4f;
    color: var(--heading);
    clip-path: polygon(0 0, 100% 0, 100% calc(100% - 15.5px), calc(100% - 15.5px) 100%, 0 100%);
  }
  .tag-cut {
    padding: 0.25rem 0.6rem 0.2rem;
    clip-path: polygon(6px 0, 100% 0, calc(100% - 6px) 100%, 0 100%);
    background: rgba(236, 228, 248, 0.1);
    font-family: var(--font-display);
    font-size: 0.68rem;
    letter-spacing: 0.1em;
    color: var(--heading);
  }
  .tag-cut.live {
    background: var(--teal);
    color: #06211c;
  }
  .num-cut {
    display: flex;
    align-items: baseline;
    gap: 0.5rem;
  }
  .num-cut b {
    font-family: var(--font-display);
    font-size: 2.4rem;
    color: var(--heading);
    line-height: 1;
  }
  .num-cut span {
    font-family: var(--font-display);
    font-size: 0.7rem;
    letter-spacing: 0.16em;
    color: var(--accent-text);
  }

  /* ---------- 5. today ---------- */
  .today-demo {
    max-width: 640px;
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }
  .t-day {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    padding: 0.55rem 0.8rem;
    border-radius: 6px;
    background: linear-gradient(90deg, rgba(94, 234, 212, 0.14), rgba(10, 8, 20, 0.55) 55%);
    border-left: 3px solid var(--teal);
    font-family: var(--font-display);
    color: var(--heading);
  }
  .t-day.later {
    margin-top: 0.75rem;
    background: rgba(10, 8, 20, 0.55);
    border-left-color: transparent;
  }
  .t-chip {
    padding: 0.15rem 0.5rem;
    border-radius: 4px;
    background: var(--teal);
    color: #06211c;
    font-size: 0.7rem;
    letter-spacing: 0.1em;
  }
  .t-count {
    margin-left: auto;
    font-size: 0.75rem;
    color: var(--text-muted);
  }
  .t-card {
    display: flex;
    border: 1px solid var(--surface-border);
    border-radius: 12px;
    background: var(--surface);
    overflow: hidden;
  }
  .t-card.is-today {
    border-color: rgba(94, 234, 212, 0.35);
    box-shadow: inset 3px 0 0 var(--teal);
  }
  .t-time {
    min-width: 8.5rem;
    padding: 0.9rem 1rem;
    border-right: 1px solid var(--surface-border);
    font-family: var(--font-display);
    font-size: 1.2rem;
    color: var(--heading);
  }
  .is-today .t-time {
    background: rgba(94, 234, 212, 0.08);
    color: var(--teal-text);
  }
  .t-body {
    padding: 0.9rem 1rem;
    color: var(--heading);
  }
  .t-body small {
    display: block;
    margin-top: 0.2rem;
    color: var(--teal-text);
    font-size: 0.8rem;
  }

  /* ---------- 6. empty ---------- */
  .empties {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(300px, 1fr));
    gap: 1.25rem;
    align-items: start;
  }
  .empty-box {
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.5rem;
    padding: 2.5rem 1.5rem;
    text-align: center;
    border: 1px dashed rgba(236, 228, 248, 0.22);
    border-radius: 12px;
    overflow: hidden;
    background:
      linear-gradient(rgba(236, 228, 248, 0.035) 1px, transparent 1px) 0 0 / 28px 28px,
      linear-gradient(90deg, rgba(236, 228, 248, 0.035) 1px, transparent 1px) 0 0 / 28px 28px,
      rgba(0, 0, 0, 0.15);
  }
  .empty-box.small {
    padding: 1.5rem;
  }
  .empty-box b {
    font-family: var(--font-display);
    color: var(--heading);
    font-size: 1.05rem;
  }
  .empty-box p {
    max-width: 32ch;
    font-size: 0.88rem;
    margin-bottom: 0.4rem;
  }
  .watermark {
    position: absolute;
    inset: auto -0.5rem -1.2rem auto;
    font-family: var(--font-display);
    font-size: 4.5rem;
    line-height: 1;
    color: transparent;
    -webkit-text-stroke: 1px rgba(236, 228, 248, 0.08);
    pointer-events: none;
    white-space: nowrap;
  }
  .crosshair {
    width: 48px;
    height: 48px;
    fill: none;
    stroke: var(--accent-text);
    stroke-width: 2;
    opacity: 0.7;
  }
  .quiet-day {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
  }
  .quiet-row {
    display: flex;
    justify-content: space-between;
    gap: 1rem;
    padding: 0.8rem 1rem;
    border: 1px dashed rgba(236, 228, 248, 0.18);
    border-radius: 10px;
    font-size: 0.88rem;
  }
  .quiet-row a {
    color: var(--teal-text);
    font-weight: 600;
  }
</style>
