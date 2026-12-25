import { expect, it } from 'vitest'
import { eachLimit } from './each-limit'

it('runs every item once, never more than the limit at a time', async () => {
  const seen: number[] = []
  let running = 0
  let most = 0
  await eachLimit([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
    most = Math.max(most, ++running)
    await Promise.resolve()
    seen.push(n)
    running--
  })
  expect(seen.sort()).toEqual([1, 2, 3, 4, 5, 6, 7])
  expect(most).toBe(3)
})

it('does nothing for no items, and passes a failure on', async () => {
  await expect(eachLimit([], 3, async () => {})).resolves.toBeUndefined()
  await expect(
    eachLimit([1], 3, async () => {
      throw new Error('down')
    })
  ).rejects.toThrow('down')
})
