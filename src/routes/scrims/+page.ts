import type { PageLoad } from './$types'

// Most of this page's code is the signed-in board, so signed-out visitors don't download it.
export const load: PageLoad = async ({ data }) => ({
  ...data,
  SignedInBoard: data.board ? (await import('./SignedInBoard.svelte')).default : null,
})
