<!--
  Map art filling its parent, under a radial wash that keeps text readable. The parent needs
  `position: relative` and `isolation: isolate`. An unknown map draws nothing.
-->
<script lang="ts">
  import { mapArtUrl } from '#lib/map-art.ts'

  let { map }: { map: string | null | undefined } = $props()

  const url = $derived(mapArtUrl(map))
</script>

{#if url}
  <img src={url} alt="" class="map-art" />
  <span class="map-wash"></span>
{/if}

<style>
  .map-art,
  .map-wash {
    position: absolute;
    inset: 0;
    z-index: -1;
    width: 100%;
    height: 100%;
  }

  .map-art {
    object-fit: cover;
  }

  .map-wash {
    background: radial-gradient(
      ellipse at center,
      rgba(28, 16, 52, 0.66) 0%,
      rgba(24, 12, 46, 0.88) 100%
    );
  }
</style>
