/**
 * Readable by the page, unlike the session cookie: '1' when this browser is signed in, '0' when it
 * is known not to be. It only decides whether to ask the server; it grants nothing.
 */
export const VIEWER_HINT_COOKIE = 'signed_in'
