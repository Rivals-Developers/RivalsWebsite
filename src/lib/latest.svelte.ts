const isPromise = <T>(value: T | Promise<T>): value is Promise<T> => value instanceof Promise

/**
 * The newest settled value of data that may still be streaming in. Refreshing the page replaces
 * the promise; the old value stays on screen until the new one arrives. A new `key` (another
 * match, another player) starts over.
 */
export function latest<T>(source: () => T | Promise<T>, key: () => unknown) {
  let settled = $state.raw<{ key: unknown; value: T } | null>(null)
  let failed = $state(false)

  $effect(() => {
    const value = source()
    const forKey = key()
    failed = false
    if (!isPromise(value)) {
      settled = { key: forKey, value }
      return
    }
    let current = true
    value.then(
      (result) => current && (settled = { key: forKey, value: result }),
      () => current && (failed = true)
    )
    return () => (current = false)
  })

  return {
    /** Undefined until the first value for this key arrives. */
    get value(): T | undefined {
      const value = source()
      if (!isPromise(value)) return value
      return settled && settled.key === key() ? settled.value : undefined
    },
    get failed() {
      return failed
    },
  }
}
