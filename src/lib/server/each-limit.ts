/** Run `task` for every item, at most `limit` at a time. Rejects as soon as one task does. */
export async function eachLimit<T>(
  items: Iterable<T>,
  limit: number,
  task: (item: T) => Promise<unknown>
): Promise<void> {
  // The workers share one iterator, so each takes the next item nobody has.
  const queue = items[Symbol.iterator]()
  await Promise.all(
    Array.from({ length: limit }, async () => {
      for (let next = queue.next(); !next.done; next = queue.next()) await task(next.value)
    })
  )
}
