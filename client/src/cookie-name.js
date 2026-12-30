/**
 * Pure session-cookie name rules and change-decision logic.
 *
 * Mirrors the server's `isValidCookieName` so the panel can reject an invalid
 * draft before opening the destructive confirmation dialog. Kept free of
 * React/DOM imports so node:test can exercise every branch.
 */

/** RFC 6265 token characters: what a cookie name may contain. */
const COOKIE_NAME_PATTERN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/

/**
 * @param {unknown} name
 * @returns {boolean}
 */
export function isValidCookieName(name) {
  return typeof name === 'string'
    && name.length > 0
    && name.length <= 128
    && COOKIE_NAME_PATTERN.test(name)
    && !/^__(?:host|secure|http)-/i.test(name)
}

/**
 * Decide what a save/reset click should do. `invalid` is returned before any
 * confirmation dialog, so a malformed name cannot promise an all-device
 * sign-out only to fail with a 400 after the operator confirms.
 * @param {{ reset?: boolean, saving: boolean, source: 'deployment'|'panel', current: string, deployment: string, draft: string }} input
 * @returns {{ kind: 'ignore' } | { kind: 'invalid' } | { kind: 'submit', name: string, reset: boolean } | { kind: 'confirm', name: string, reset: boolean }}
 */
export function cookieNameChangeAction({ reset = false, saving, source, current, deployment, draft }) {
  if (saving) return { kind: 'ignore' }
  if (reset) {
    if (source !== 'panel') return { kind: 'ignore' }
    if (deployment === current) return { kind: 'submit', name: deployment, reset: true }
    return { kind: 'confirm', name: deployment, reset: true }
  }
  if (draft === current) return { kind: 'ignore' }
  if (!isValidCookieName(draft)) return { kind: 'invalid' }
  return { kind: 'confirm', name: draft, reset: false }
}
