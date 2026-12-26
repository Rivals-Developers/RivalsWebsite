<!-- VALORANT role icons, redrawn from the game's. Flex isn't a role in the game: its icon is ours. -->
<script lang="ts" module>
  import type { Role } from '#lib/subs.ts'

  const PATHS: Record<Role, string> = {
    Duelist:
      'M27.5 11.7A64 64 0 0 1 100.5 11.7L64 48.5ZM116.3 27.5A64 64 0 0 1 116.3 100.5L79.5 64ZM100.5 116.3A64 64 0 0 1 27.5 116.3L64 79.5ZM11.7 100.5A64 64 0 0 1 11.7 27.5L48.5 64Z',
    Initiator:
      'M42 4L71.3 52.3H19.3L66 128A64 64 0 0 1 42 4ZM88.7 123.3L58.3 74.3H110.3L64.7 0A64 64 0 0 1 88.7 123.3Z',
    Controller:
      'M0 65.5L64.5 12.7 128 65A64 64 0 1 0 0 65.5ZM6.2 91.2L64.5 42.7 122.2 90.7A64 64 0 0 1 109.6 109L64.5 72.7 19.4 109.7A64 64 0 0 1 6.2 91.2ZM39.6 123.2L64.5 102.7 89 122.9A64 64 0 0 1 39.6 123.2Z',
    Sentinel:
      'M14.3 24A64 64 0 0 1 113.7 24ZM34 45.7H94.7L64.3 98ZM5.3 39.6L56 127.5A64 64 0 0 1 5.3 39.6ZM123.3 39.6A64 64 0 0 1 72.6 127.5Z',
    // One piece per role around a solid centre.
    Flex: 'M72 .5A64 64 0 0 1 127.5 56H105.2A42 42 0 0 0 72 22.8ZM127.5 72A64 64 0 0 1 72 127.5V105.2A42 42 0 0 0 105.2 72ZM56 127.5A64 64 0 0 1 .5 72H22.8A42 42 0 0 0 56 105.2ZM.5 56A64 64 0 0 1 56 .5V22.8A42 42 0 0 0 22.8 56ZM64 38A26 26 0 0 1 64 90A26 26 0 0 1 64 38Z',
  }
</script>

<script lang="ts">
  let { role, size = 16 }: { role: Role; size?: number } = $props()
</script>

<svg width={size} height={size} viewBox="0 0 128 128" fill="currentColor" aria-hidden="true">
  <path d={PATHS[role]} />
</svg>
