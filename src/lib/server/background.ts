import { waitUntil } from '@vercel/functions'

/** Run `task` after the response, so the reader never waits for it or sees it fail. */
export function runInBackground(label: string, task: () => Promise<unknown>): void {
  const promise = task().catch((err) => console.error(`${label} failed:`, err))
  try {
    waitUntil(promise)
  } catch {
    // Outside Vercel there is no request context; the promise still runs.
  }
}
