<!-- Public scrim board (signed out, or signed in without a current-season team): read-only cards. -->
<script lang="ts">
  import CardBoard from './CardBoard.svelte'
  import type { ScrimRequest } from '#lib/scrims/rules.ts'
  import type { Art } from '#lib/scrims/format.ts'

  let {
    requests,
    art,
    signedIn,
    now,
    initialRequestId = null,
  }: {
    requests: ScrimRequest[]
    art: Art
    signedIn: boolean
    now: Date
    initialRequestId?: string | null
  } = $props()
</script>

<CardBoard {requests} {art} {now} {signedIn} {initialRequestId} />
