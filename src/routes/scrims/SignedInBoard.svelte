<!-- The signed-in board and its state. +page.ts loads it only for viewers who have a board. -->
<script lang="ts">
  import { untrack } from 'svelte'
  import { createBoard, type BoardData } from './board.svelte'
  import ScrimBoard from './ScrimBoard.svelte'
  import type { MapOption } from '#lib/scrims/rules.ts'
  import type { Art } from '#lib/scrims/format.ts'

  let {
    board,
    art,
    mapOptions,
    initialRequestId,
  }: {
    /** Null only on a reload after the session ended; the last board stays up. */
    board: BoardData | null
    art: Art
    mapOptions: MapOption[]
    initialRequestId: string | null
  } = $props()

  // Created once so drafts and focus survive reloads; server data replaces its state after each action.
  const b = untrack(() => createBoard(board!))
  $effect(() => {
    if (board) b.sync(board)
  })
</script>

<ScrimBoard {b} {art} {mapOptions} {initialRequestId} />
