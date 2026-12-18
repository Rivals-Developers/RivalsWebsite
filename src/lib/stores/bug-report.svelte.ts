/**
 * Whether the bug report form is open. The form lives once, in the root
 * layout; the floating button opens it, and on phones the header menu does
 * instead (the floating button is hidden there so it can't cover content).
 */
let open = $state(false)

export const bugReport = {
  get open() {
    return open
  },
  set open(value: boolean) {
    open = value
  },
}
