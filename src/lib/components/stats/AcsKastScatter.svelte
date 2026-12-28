<script lang="ts" module>
  export type ScatterPoint = {
    key: string
    name: string
    acs: number
    kast: number
    /** The signed-in player's own dot; only marked once they press Find me. */
    isViewer: boolean
    /** Full rank as assigned on the site ("Gold 2", "Immortal 120rr"). */
    rankLabel: string | null
    /** Rank group the dot is coloured by ("Gold"), null when unranked. */
    rankTier: string | null
  }

  /** Every division of a rank shares one colour: Gold 1–3 are all gold. */
  const RANK_COLORS: Record<string, string> = {
    Iron: '#8b8b8b',
    Bronze: '#b97a3d',
    Silver: '#d4dce3',
    Gold: '#eab308',
    Platinum: '#22b8cf',
    Diamond: '#d77bf3',
    Ascendant: '#34d399',
    Immortal: '#f43f5e',
    Radiant: '#fff4b8',
  }
  const RANK_TIERS = Object.keys(RANK_COLORS)
</script>

<script lang="ts">
  import { onMount } from 'svelte'
  import * as d3 from 'd3'

  let {
    points,
    highlightKey = null,
  }: {
    points: ScatterPoint[]
    /** The viewer's point, set only after they press Find me. */
    highlightKey?: string | null
  } = $props()

  /**
   * Only events whose ranks were recorded at the time offer rank colours.
   * Older seasons have none, and today's ranks would misrepresent them.
   */
  const hasRanks = $derived(points.some((p) => p.rankTier))
  let rankToggle = $state(false)
  const colorByRank = $derived(hasRanks && rankToggle)
  const highlighted = $derived(points.find((p) => p.key === highlightKey) ?? null)

  /** Legend entries for the ranks actually on the plot, low to high. */
  const legend = $derived.by(() => {
    const counts = d3.rollup(
      points,
      (group) => group.length,
      (p) => p.rankTier
    )
    const entries = RANK_TIERS.filter((t) => counts.has(t)).map((t) => ({
      tier: t,
      color: RANK_COLORS[t],
      count: counts.get(t) ?? 0,
    }))
    const unranked = counts.get(null) ?? 0
    return { entries, unranked }
  })

  function dotFill(p: ScatterPoint): string | null {
    if (!colorByRank) return null
    return p.rankTier ? (RANK_COLORS[p.rankTier] ?? null) : null
  }

  const MARGIN = { top: 16, right: 20, bottom: 44, left: 52 }
  const RADIUS = 4.5
  /** Screen-space distance that counts as "on" a point — also gathers stacked ones. */
  const HOVER_RADIUS = 9
  /** A fingertip is far less precise than a cursor. */
  const TAP_RADIUS = 14
  /** Movement beyond this between touch down and up is a pan, not a tap. */
  const TAP_SLOP = 10
  const MAX_ZOOM = 25

  let container: HTMLDivElement
  let svgEl: SVGSVGElement
  let width = $state(0)
  let height = $state(0)
  let transform = $state(d3.zoomIdentity)
  let hovered = $state<{ x: number; y: number; items: ScatterPoint[] } | null>(null)

  const innerW = $derived(Math.max(0, width - MARGIN.left - MARGIN.right))
  const innerH = $derived(Math.max(0, height - MARGIN.top - MARGIN.bottom))

  /** Padded domains so edge points are not clipped by the frame. */
  function paddedExtent(values: number[], pad: number): [number, number] {
    const [lo, hi] = d3.extent(values) as [number, number]
    if (lo === undefined) return [0, 1]
    const span = hi - lo || Math.abs(hi) || 1
    return [lo - span * pad, hi + span * pad]
  }

  const baseX = $derived(
    d3
      .scaleLinear()
      .domain(
        paddedExtent(
          points.map((p) => p.kast),
          0.06
        )
      )
      .range([0, innerW])
  )
  const baseY = $derived(
    d3
      .scaleLinear()
      .domain(
        paddedExtent(
          points.map((p) => p.acs),
          0.06
        )
      )
      .range([innerH, 0])
  )
  const x = $derived(transform.rescaleX(baseX))
  const y = $derived(transform.rescaleY(baseY))

  /**
   * Least-squares line of ACS on KAST, with r² so the strength of the trend is
   * readable at a glance. Null with fewer than two distinct KAST values.
   */
  const fit = $derived.by(() => {
    const n = points.length
    if (n < 2) return null
    const mx = d3.mean(points, (p) => p.kast)!
    const my = d3.mean(points, (p) => p.acs)!
    let sxy = 0
    let sxx = 0
    let syy = 0
    for (const p of points) {
      sxy += (p.kast - mx) * (p.acs - my)
      sxx += (p.kast - mx) ** 2
      syy += (p.acs - my) ** 2
    }
    if (sxx === 0) return null
    const slope = sxy / sxx
    return {
      slope,
      intercept: my - slope * mx,
      r2: syy === 0 ? 1 : (sxy * sxy) / (sxx * syy),
    }
  })
  let showFit = $state(false)

  /** The fit drawn across whatever KAST range is in view. */
  const fitLine = $derived.by(() => {
    if (!fit) return null
    const [k0, k1] = x.domain()
    return {
      x1: x(k0),
      y1: y(fit.intercept + fit.slope * k0),
      x2: x(k1),
      y2: y(fit.intercept + fit.slope * k1),
    }
  })

  // The found point is drawn last so it is never buried under someone else's.
  const drawOrder = $derived(
    highlighted ? [...points.filter((p) => p !== highlighted), highlighted] : points
  )

  /**
   * Same-spot counts: tied stats render as one dot, so mark it with a ring
   * and the tooltip lists everyone under it.
   */
  const stackKey = (p: ScatterPoint) => `${p.kast.toFixed(1)}|${Math.round(p.acs)}`
  const stackCounts = $derived(d3.rollup(points, (group) => group.length, stackKey))

  let zoom: d3.ZoomBehavior<SVGSVGElement, unknown>

  onMount(() => {
    const ro = new ResizeObserver(([entry]) => {
      width = entry.contentRect.width
      height = entry.contentRect.height
    })
    ro.observe(container)

    zoom = d3
      .zoom<SVGSVGElement, unknown>()
      .scaleExtent([1, MAX_ZOOM])
      .on('zoom', (event: d3.D3ZoomEvent<SVGSVGElement, unknown>) => {
        transform = event.transform
        hovered = null
      })
    d3.select(svgEl).call(zoom).on('dblclick.zoom', null)

    return () => ro.disconnect()
  })

  // Panning stays inside the plot; refreshed when the plot resizes.
  $effect(() => {
    if (!zoom || innerW <= 0 || innerH <= 0) return
    zoom
      .extent([
        [MARGIN.left, MARGIN.top],
        [MARGIN.left + innerW, MARGIN.top + innerH],
      ])
      .translateExtent([
        [0, 0],
        [innerW, innerH],
      ])
  })

  // New data (filters, a different season) starts zoomed out.
  $effect(() => {
    void points
    if (zoom && svgEl) d3.select(svgEl).call(zoom.transform, d3.zoomIdentity)
  })

  function resetZoom() {
    d3.select(svgEl).transition().duration(300).call(zoom.transform, d3.zoomIdentity)
  }

  // Find me: zoom in around the viewer's point so it stands out of the crowd.
  // Runs after the reset above, so it wins when both fire on the same update.
  $effect(() => {
    const target = highlighted
    if (!zoom || !svgEl || !target || innerW <= 0 || innerH <= 0) return
    const k = 3
    const t = d3.zoomIdentity
      .translate(innerW / 2, innerH / 2)
      .scale(k)
      .translate(-baseX(target.kast), -baseY(target.acs))
    d3.select(svgEl).transition().duration(500).call(zoom.transform, t)
  })

  let xAxisEl: SVGGElement
  let yAxisEl: SVGGElement
  let xGridEl: SVGGElement
  let yGridEl: SVGGElement

  $effect(() => {
    if (innerW <= 0 || innerH <= 0) return
    const xTicks = Math.max(2, Math.floor(innerW / 80))
    const yTicks = Math.max(2, Math.floor(innerH / 50))
    d3.select(xAxisEl).call(
      d3
        .axisBottom(x)
        .ticks(xTicks)
        .tickFormat((v) => `${v}%`)
    )
    d3.select(yAxisEl).call(d3.axisLeft(y).ticks(yTicks))
    d3.select(xGridEl).call(
      d3
        .axisBottom(x)
        .ticks(xTicks)
        .tickSize(-innerH)
        .tickFormat(() => '')
    )
    d3.select(yGridEl).call(
      d3
        .axisLeft(y)
        .ticks(yTicks)
        .tickSize(-innerW)
        .tickFormat(() => '')
    )
  })

  function pointsNear(event: PointerEvent, radius: number) {
    const [mx, my] = d3.pointer(event, svgEl)
    const px = mx - MARGIN.left
    const py = my - MARGIN.top
    if (px < 0 || py < 0 || px > innerW || py > innerH) return null
    const near = points
      .map((p) => ({ p, d: Math.hypot(x(p.kast) - px, y(p.acs) - py) }))
      .filter((n) => n.d <= radius)
      .sort((a, b) => a.d - b.d)
      .map((n) => n.p)
    return near.length > 0 ? { x: mx, y: my, items: near } : null
  }

  // Touch has no hover: a stationary tap fires no pointermove, and pointerleave
  // follows every lift. So touch selects on tap and keeps it until the next tap.
  function handlePointerMove(event: PointerEvent) {
    if (event.pointerType === 'touch') return
    hovered = pointsNear(event, HOVER_RADIUS)
  }

  function handlePointerLeave(event: PointerEvent) {
    if (event.pointerType !== 'touch') hovered = null
  }

  let tapStart: { x: number; y: number } | null = null

  function handlePointerDown(event: PointerEvent) {
    tapStart =
      event.pointerType === 'touch' && event.isPrimary
        ? { x: event.clientX, y: event.clientY }
        : null
  }

  function handlePointerUp(event: PointerEvent) {
    if (!tapStart || event.pointerType !== 'touch') return
    const moved = Math.hypot(event.clientX - tapStart.x, event.clientY - tapStart.y)
    tapStart = null
    if (moved <= TAP_SLOP) hovered = pointsNear(event, TAP_RADIUS)
  }

  /** As many rows (~64px each) as fit in the plot, so a short phone plot never clips. */
  const maxTooltipItems = $derived(Math.max(1, Math.min(8, Math.floor((height - 56) / 64))))
  const tooltipItems = $derived(hovered ? hovered.items.slice(0, maxTooltipItems) : [])

  /** Beside the pointer where it fits, flipped and then clamped so it never clips. */
  let tipW = $state(0)
  let tipH = $state(0)
  const tooltipPos = $derived.by(() => {
    if (!hovered) return null
    const gap = 12
    const edge = 4
    let left = hovered.x + gap
    if (left + tipW > width - edge) left = hovered.x - gap - tipW
    left = Math.max(edge, Math.min(left, width - tipW - edge))
    let top = hovered.y + gap
    if (top + tipH > height - edge) top = hovered.y - gap - tipH
    top = Math.max(edge, Math.min(top, height - tipH - edge))
    return { left, top }
  })
</script>

<div class="scatter">
  <div class="scatter-bar">
    <span class="scatter-hint scatter-hint-mouse"
      >Scroll to zoom · drag to pan · double-click or reset to zoom out</span
    >
    <span class="scatter-hint scatter-hint-touch">Tap a dot · pinch to zoom · drag to pan</span>
    <span class="bar-actions">
      {#if transform.k > 1}
        <button type="button" class="bar-btn" onclick={resetZoom}>
          Reset zoom ({transform.k.toFixed(1)}×)
        </button>
      {/if}
      <button
        type="button"
        class={['bar-btn', { 'bar-btn-on': showFit }]}
        aria-pressed={showFit}
        disabled={!fit}
        onclick={() => (showFit = !showFit)}
      >
        Line of best fit
      </button>
      {#if hasRanks}
        <button
          type="button"
          class={['bar-btn', { 'bar-btn-on': colorByRank }]}
          aria-pressed={colorByRank}
          onclick={() => (rankToggle = !rankToggle)}
        >
          Color by rank
        </button>
      {/if}
    </span>
  </div>

  {#if colorByRank}
    <div class="legend">
      {#each legend.entries as entry (entry.tier)}
        <span class="legend-item">
          <span class="legend-swatch" style:background={entry.color}></span>
          {entry.tier} <span class="legend-count">{entry.count}</span>
        </span>
      {/each}
      {#if legend.unranked > 0}
        <span class="legend-item">
          <span class="legend-swatch legend-swatch-none"></span>
          Unranked <span class="legend-count">{legend.unranked}</span>
        </span>
      {/if}
    </div>
  {/if}

  {#if showFit && fit}
    <div class="fit-caption">
      ACS ≈ {fit.slope.toFixed(2)} × KAST {fit.intercept < 0 ? '−' : '+'}
      {Math.abs(fit.intercept).toFixed(0)} · r² = {fit.r2.toFixed(2)}
    </div>
  {/if}

  <div class="scatter-plot" bind:this={container}>
    <svg
      bind:this={svgEl}
      {width}
      {height}
      onpointermove={handlePointerMove}
      onpointerleave={handlePointerLeave}
      onpointerdown={handlePointerDown}
      onpointerup={handlePointerUp}
      onpointercancel={() => (tapStart = null)}
      ondblclick={resetZoom}
      role="img"
      aria-label="Scatter plot of each player's ACS against KAST percentage"
    >
      <defs>
        <clipPath id="scatter-clip">
          <rect width={innerW} height={innerH}></rect>
        </clipPath>
      </defs>
      <g transform="translate({MARGIN.left},{MARGIN.top})">
        <g class="grid" bind:this={xGridEl} transform="translate(0,{innerH})"></g>
        <g class="grid" bind:this={yGridEl}></g>

        <g clip-path="url(#scatter-clip)">
          {#if showFit && fitLine}
            <line class="fit" {...fitLine}></line>
          {/if}
          {#each drawOrder as p (p.key)}
            <circle
              class={[
                'dot',
                {
                  'dot-ranked': colorByRank,
                  'dot-unranked': colorByRank && !p.rankTier,
                  'dot-found': p === highlighted,
                  'dot-stacked': (stackCounts.get(stackKey(p)) ?? 1) > 1,
                  'dot-hovered': hovered?.items.includes(p),
                },
              ]}
              style:fill={p === highlighted || hovered?.items.includes(p) ? null : dotFill(p)}
              cx={x(p.kast)}
              cy={y(p.acs)}
              r={p === highlighted ? RADIUS + 2 : RADIUS}
            ></circle>
          {/each}
          {#if highlighted}
            <circle
              class="found-ring"
              cx={x(highlighted.kast)}
              cy={y(highlighted.acs)}
              r={RADIUS + 8}
            ></circle>
            <text
              class="found-label"
              x={x(highlighted.kast)}
              y={y(highlighted.acs) - RADIUS - 12}
              text-anchor="middle">{highlighted.name}</text
            >
          {/if}
        </g>

        <g class="axis" bind:this={xAxisEl} transform="translate(0,{innerH})"></g>
        <g class="axis" bind:this={yAxisEl}></g>

        <text class="axis-label" x={innerW / 2} y={innerH + 36} text-anchor="middle">KAST %</text>
        <text
          class="axis-label"
          transform="translate({-40},{innerH / 2}) rotate(-90)"
          text-anchor="middle">ACS</text
        >
      </g>
    </svg>

    {#if hovered && tooltipPos}
      <div
        class="tooltip"
        bind:offsetWidth={tipW}
        bind:offsetHeight={tipH}
        style="left: {tooltipPos.left}px; top: {tooltipPos.top}px"
      >
        {#if hovered.items.length > 1}
          <div class="tooltip-head">{hovered.items.length} players here</div>
        {/if}
        {#each tooltipItems as p (p.key)}
          <div class="tooltip-row">
            <span class={['tooltip-name', { 'tooltip-mine': p === highlighted }]}>{p.name}</span>
            {#if p.rankLabel}
              <span class="tooltip-rank" style:color={p.rankTier ? RANK_COLORS[p.rankTier] : null}
                >{p.rankLabel}</span
              >
            {/if}
            <span class="tooltip-stats">
              <span>ACS <b>{p.acs.toFixed(0)}</b></span>
              <span>KAST <b>{p.kast.toFixed(1)}%</b></span>
            </span>
          </div>
        {/each}
        {#if hovered.items.length > tooltipItems.length}
          <div class="tooltip-more">
            +{hovered.items.length - tooltipItems.length} more — zoom in
          </div>
        {/if}
      </div>
    {/if}
  </div>
</div>

<style src="./AcsKastScatter.css"></style>
