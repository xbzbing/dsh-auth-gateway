/**
 * Settings-panel API for the login gateway: the authenticated operator
 * surface behind `/login-api/*`.
 *
 * Extracted from lib/gateway.js the same way lib/gateway-otp.js was, and for
 * the same reason — the gateway file must stay reviewable (it crossed 1000
 * lines as this surface grew). The handlers share one concern: what a
 * signed-in operator may read (the plugin config snapshot, the running
 * version and update state) plus the runtime overrides they may write
 * (`cookieName` / `cookieSecure`, and the session-persistence decision,
 * each persisted through the plugin's credential record).
 *
 * A module of plain functions bound to the gateway's public state and the
 * private helpers it cannot reach directly. `createPanelApi(gateway, priv,
 * state)` returns the route handlers plus the effective-policy readers the
 * gateway's own cookie minting consults.
 */

import { getOTPStatus } from './otp-store.js'
import { tokenFromCookieHeader, requestIsSecure, secureForPolicy, sessionCookie, expiredCookie, isValidCookieName } from './auth.js'
import { verifyPassword } from './store.js'
import { retryAfterSeconds } from './rate-limit.js'
import { normalizeTrustedProxies, canonIp } from './client-ip.js'

/**
 * @param {object} gateway - the LoginGateway instance (public state:
 *   `sessions`, `otp`, `cookieSecure`, `versionInfo`, `updateChecker`,
 *   `updateCheckAuto`, `onError`). Values are read live, never snapshotted —
 *   `onError` is wired by the plugin AFTER construction.
 * @param {object} priv - the gateway's private helpers, bound in the
 *   constructor: `json`, `readJson`, `verifiedTokenOr401`, `authEvent`,
 *   `otpActive`, `lockedSeconds`.
 * @param {object} [state]
 * @param {import('./session-store.js').CookieNameOverride|null} [state.cookieNameOverride] -
 *   panel-owned session-cookie name and monotonic epoch read from the
 *   credential record at startup (null = no record; the deployment config
 *   rules).
 * @param {{read: () => Promise<import('./session-store.js').CookieNameOverride|null>, write: (state: import('./session-store.js').CookieNameOverride) => Promise<void>}} [state.cookieNameOverrideStore] -
 *   persistence half of the cookie-name override; absent → the POST route
 *   reports storage unavailable (the panel still renders the action and
 *   surfaces the server error).
 * @param {'auto'|true|false|null} [state.cookieSecureOverride] - panel-owned
 *   Secure policy read from the credential record at plugin start (null =
 *   none; the composition value rules).
 * @param {{read: () => Promise<'auto'|true|false|null>, write: (mode: 'auto'|true|false) => Promise<void>, clear: () => Promise<void>}} [state.cookieSecureOverrideStore] -
 *   persistence half of the override, wired by the plugin entry
 *   (ctx.credentials record 'dsh-auth-gateway/cookie-secure'); absent → the
 *   POST route reports storage unavailable (the panel still renders the
 *   action and surfaces the server error).
 * @param {boolean} [state.sessionPersistence=false] - deployment default for
 *   the optional session-table persistence (config `sessionPersistence`).
 * @param {boolean|null} [state.sessionPersistenceOverride] - panel-owned value
 *   read from the credential record at plugin start (null = none).
 * @param {{read: () => Promise<boolean|null>, write: (enabled: boolean) => Promise<void>}} [state.sessionPersistenceStore] -
 *   persistence half of that override (ctx.credentials record
 *   'dsh-auth-gateway/session-persistence'); absent → the POST route reports
 *   storage unavailable (the panel still renders the action). No `clear`: unlike
 *   cookieSecure, the panel offers no "restore deployment config" for this
 *   field — turning it off is an explicit `false`.
 * @param {string[]|null} [state.trustedProxiesOverride] - panel-owned
 *   trusted-proxy rule list read from the credential record at startup
 *   (null = none; the deployment config `trustedProxies` rules).
 * @param {{read: () => Promise<string[]|null>, write: (rules: string[]) => Promise<void>, clear: () => Promise<void>}} [state.trustedProxiesOverrideStore]
 *   persistence half of the override, wired by the plugin entry
 *   (ctx.credentials record 'dsh-auth-gateway/proxy-trust'); absent → the
 *   POST route reports storage unavailable.
 * @returns {{cookieSecureMode: () => ('auto'|true|false), cookieSecureSource: () => ('deployment'|'panel'), sessionPersistenceEnabled: () => boolean, sessionPersistenceSource: () => ('deployment'|'panel'), trustedProxiesEffective: () => string[], trustedProxiesSource: () => ('deployment'|'panel'), serveSettings: Function, serveSessionProbe: Function, handleSetCookieName: Function, handleSetCookieSecure: Function, handleSetSessionPersistence: Function, handleSetTrustedProxies: Function, handleGetVersion: Function}}
 */

export function createPanelApi(gateway, priv, { cookieNameOverride, cookieNameOverrideStore, cookieSecureOverride, cookieSecureOverrideStore, sessionPersistence = false, sessionPersistenceOverride, sessionPersistenceStore, trustedProxiesOverride = null, trustedProxiesOverrideStore } = {}) {
  const { json, readJson, verifiedTokenOr401, authEvent, otpActive, lockedSeconds } = priv

  // The deployment config is the fallback for reset and for an absent/corrupt
  // panel override. Capture it before applying a valid startup override.
  const deploymentCookieName = gateway.cookieName
  let panelCookieName = null
  let cookieNameGeneration = 0
  if (cookieNameOverride !== undefined && cookieNameOverride !== null) {
    const validName = cookieNameOverride.name === null || isValidCookieName(cookieNameOverride.name)
    if (Number.isSafeInteger(cookieNameOverride.generation) && cookieNameOverride.generation >= 1 && validName) {
      panelCookieName = cookieNameOverride.name
      cookieNameGeneration = cookieNameOverride.generation
      if (panelCookieName !== null) gateway.cookieName = panelCookieName
    } else {
      // The stored record was readable but malformed: fall back to the
      // deployment name, but never pretend the epoch is still zero.
      cookieNameGeneration = null
    }
  }
  gateway.cookieNameGeneration = cookieNameGeneration
  let cookieNameChangeInFlight = false

  /** Effective session-cookie name. Every gateway cookie helper reads this live. */
  const cookieName = () => gateway.cookieName

  /** Where the effective session-cookie name comes from, for the panel card. */
  const cookieNameSource = () => (panelCookieName === null ? 'deployment' : 'panel')

  // Runtime override persisted through the plugin credential record (the
  // settings panel is the writer). null = no override; 'auto'/true/false =
  // panel-owned value, takes precedence over the composition value.
  // Named panelOverride — `override` would collide with the gateway class's
  // own option key of the same spelling in this module's call sites.
  let panelOverride = cookieSecureOverride === true || cookieSecureOverride === false || cookieSecureOverride === 'auto'
    ? cookieSecureOverride
    : null

  /** Effective Secure policy: the panel override when one exists, else the composition value. */
  const cookieSecureMode = () => (panelOverride === null ? gateway.cookieSecure : panelOverride)

  /** Where the effective policy comes from, for the panel card. */
  const cookieSecureSource = () => (panelOverride === null ? 'deployment' : 'panel')

  // Session persistence: same shape as the cookieSecure override, but a
  // two-state boolean. `null` = the deployment config decides.
  let persistenceOverride = sessionPersistenceOverride === true || sessionPersistenceOverride === false
    ? sessionPersistenceOverride
    : null

  /** Effective session-persistence decision (panel override beats the config). */
  const sessionPersistenceEnabled = () => (persistenceOverride === null ? sessionPersistence === true : persistenceOverride)

  /** Where the effective decision comes from, for the panel card. */
  const sessionPersistenceSource = () => (persistenceOverride === null ? 'deployment' : 'panel')

  // Trusted-proxy rules: the same override shape as cookieSecure /
  // sessionPersistence — a persisted panel list beats the deployment
  // `trustedProxies`, and clearing it returns to the deployment value.
  // `[]` is a legitimate override ("trust no proxy"), so presence of the
  // record — not emptiness — is what makes this 'panel'.
  let proxyOverride = Array.isArray(trustedProxiesOverride)
    ? normalizeTrustedProxies(trustedProxiesOverride)
    : null
  /** Serializes rule writes: one save/reset at a time (see the handler). */
  let trustedProxiesChangeInFlight = false
  /** Effective rule list (panel override beats the deployment config). */
  const trustedProxiesEffective = () => (proxyOverride === null ? gateway.deploymentTrustedProxies : proxyOverride)
  /** Where the effective rules come from, for the panel card. */
  const trustedProxiesSource = () => (proxyOverride === null ? 'deployment' : 'panel')
  if (proxyOverride !== null) gateway.setTrustedProxies(proxyOverride)

  /** GET /login-api/settings — return current plugin configuration. */
  function serveSettings(req, res) {
    const token = verifiedTokenOr401(req, res)
    if (token === undefined) return

    const otpStatus = getOTPStatus()
    // Typed const (not an inline assertion): assignment to a declared type
    // makes tsc check the literal for BOTH excess properties (a renamed field
    // on the wire) and a missing required key — an assertion would waive both.
    /** @type {import('../types/panel-contract.js').PanelSettingsBody} */
    const body = {
      ok: true,
      requestSecure: requestIsSecure(req),
      config: {
        'dsh-auth-gateway': {
          ...gateway.otp,
          otpEnabled: otpActive(),
          otpStatus,
          // Effective Cookie Secure policy for the panel card: the resolved
          // mode ('auto' | true | false) plus where it comes from
          // ('deployment' = bundle/profile patch, 'panel' = runtime override
          // persisted through the credential record).
          cookieSecure: cookieSecureMode(),
          cookieSecureSource: cookieSecureSource(),
          cookieName: cookieName(),
          cookieNameSource: cookieNameSource(),
          cookieNameDeployment: deploymentCookieName,
          // Effective session-persistence decision plus its origin, so the
          // panel card can show "from the deployment config" vs "set here".
          sessionPersistence: sessionPersistenceEnabled(),
          sessionPersistenceSource: sessionPersistenceSource(),
          // Effective trusted-proxy rules plus their origin, and the SOCKET
          // peer of this very request — the address an admin behind a proxy
          // needs to add to the list (they cannot see it anywhere else).
          trustedProxies: trustedProxiesEffective(),
          trustedProxiesSource: trustedProxiesSource(),
          trustedProxiesPeer: canonIp(req.socket?.remoteAddress ?? null),
          // The ONE forwarding header this deployment believes (config
          // `trustedProxyHeader`): the card shows it read-only so the
          // operator knows which header the proxy must overwrite/append.
          trustedProxyHeader: gateway.trustedProxyHeader,
        },
      },
    }
    json(res, 200, body)
  }

  /** GET /login-api/session — does the presented cookie name a live session?
   * Answers 200 for onboarding sessions too (they are live, and the probe's
   * only job is verifying the cookie took). Exposes nothing beyond "this
   * cookie is valid", which the login page itself could learn from the
   * redirect target anyway. */
  function serveSessionProbe(req, res) {
    const token = tokenFromCookieHeader(req.headers.cookie, gateway.cookieName)
    if (token === undefined || !gateway.sessions.isValid(token)) {
      return json(res, 401, { ok: false, error: 'unauthenticated' })
    }
    json(res, 200, { ok: true })
  }

  /**
   * POST /login-api/cookie-name — change the session-cookie name, or restore
   * the deployment-config value. A real name change persists the override
   * first, then revokes EVERY session and expires both cookie names so this
   * browser and every other device must sign in again. Saving the effective
   * name (or resetting without an override) is a no-op and keeps sessions.
   * Body: `{ cookieName: string }` or `{ reset: true }`.
   */
  async function handleSetCookieName(req, res) {
    const token = verifiedTokenOr401(req, res)
    if (token === undefined) return
    if (gateway.sessions.isNeedsOnboarding(token)) {
      return json(res, 401, { ok: false, error: 'onboarding-required' })
    }
    const changeIp = gateway.sourceIp(req)
    if (!gateway.rateLimit.globalAuthAllowed(Date.now())) {
      authEvent('cookie-name-change-failed', changeIp, 'rate-limited')
      return json(res, 429, { ok: false, error: 'rate-limited' })
    }
    if (cookieNameOverrideStore === undefined) {
      authEvent('cookie-name-change-failed', changeIp, 'storage-unavailable')
      return json(res, 400, { ok: false, error: 'storage-unavailable' })
    }
    if (cookieNameChangeInFlight) {
      authEvent('cookie-name-change-failed', changeIp, 'change-in-progress')
      return json(res, 409, { ok: false, error: 'change-in-progress' })
    }
    cookieNameChangeInFlight = true
    try {
      const body = await readJson(req, res)
      if (body === undefined) return
      const reset = body !== null && typeof body === 'object' && body.reset === true
      const requested = reset ? deploymentCookieName : body?.cookieName
      if (!isValidCookieName(requested)) {
        authEvent('cookie-name-change-failed', changeIp, 'invalid-cookie-name')
        return json(res, 400, { ok: false, error: 'invalid-cookie-name' })
      }
      const current = gateway.cookieName
      /** @returns {import('../types/panel-contract.js').PanelCookieNameBody} */
      const unchanged = () => ({
        ok: true, cookieName: current, cookieNameSource: cookieNameSource(),
        cookieNameDeployment: deploymentCookieName, changed: false,
      })
      if (reset && panelCookieName === null) return json(res, 200, unchanged())
      // Saving the effective name changes neither the value nor its source:
      // no record write, no revocation, no Set-Cookie.
      if (!reset && requested === current) return json(res, 200, unchanged())
      const effectiveChange = requested !== current
      // A reset or a save of the deployment name clears the override; the
      // record stays (with name: null) so the monotonic epoch survives.
      const nextOverride = reset || requested === deploymentCookieName ? null : requested
      let nextGeneration = cookieNameGeneration
      if (effectiveChange) {
        if (cookieNameGeneration === null || !Number.isSafeInteger(cookieNameGeneration + 1)) {
          gateway.onError?.(new Error(
            'dsh-auth-gateway: 会话 Cookie 名称代际记录不可用，拒绝改名（先修复或删除 '
            + 'dsh-auth-gateway/cookie-name 凭据记录，并删除残留的 sessions.json 后重启）',
          ))
          authEvent('cookie-name-change-failed', changeIp, 'epoch-unavailable')
          return json(res, 500, { ok: false, error: 'epoch-unavailable' })
        }
        nextGeneration = cookieNameGeneration + 1
      }
      try {
        await cookieNameOverrideStore.write({ name: nextOverride, generation: nextGeneration })
      } catch (err) {
        gateway.onError?.(err)
        authEvent('cookie-name-change-failed', changeIp, 'storage-failed')
        return json(res, 500, { ok: false, error: 'storage-failed' })
      }
      panelCookieName = nextOverride
      cookieNameGeneration = nextGeneration
      gateway.cookieNameGeneration = nextGeneration
      if (!effectiveChange) {
        // Only a reset of a redundant panel override reaches here (the
        // effective name already equals the deployment name): the source
        // changes, sessions stay valid and the generation is unchanged.
        authEvent('cookie-name-change', changeIp, 'override-cleared')
        return json(res, 200, unchanged())
      }
      gateway.cookieName = requested
      const revoked = gateway.sessions.revokeAll()
      const secure = secureForPolicy(cookieSecureMode(), req)
      const clearCookies = [expiredCookie(secure, current), expiredCookie(secure, requested)]
      /** @type {import('../types/panel-contract.js').PanelCookieNameBody} */
      const state = {
        ok: true,
        cookieName: requested, cookieNameSource: cookieNameSource(),
        cookieNameDeployment: deploymentCookieName, changed: true,
      }
      if (!revoked) {
        authEvent('cookie-name-change-failed', changeIp, 'session-revoke-failed')
        return json(res, 500, { ...state, ok: false, error: 'session-revoke-failed' }, clearCookies)
      }
      authEvent('cookie-name-change', changeIp, 'changed')
      return json(res, 200, state, clearCookies)
    } finally {
      cookieNameChangeInFlight = false
    }
  }

  /**
   * POST /login-api/cookie-secure — override (or reset) the cookie Secure
   * policy. Only a fully
   * verified session may write; every change is audited like the other
   * security-state transitions (password, OTP). Persistence goes through the
   * credential record ("dsh-auth-gateway/cookie-secure") so the override
   * survives restarts and beats the composition until reset.
   * Body: `{ mode: 'auto'|true|false }` or `{ reset: true }` (drop the
   * override, back to the deployment config).
   *
   * The success response REISSUES the caller's own session cookie under the
   * new policy (same token, fresh Max-Age), so the next request — not the
   * next login — carries the new Secure attribute. The browser accepts the
   * overwrite only from a secure origin: a plaintext entry cannot replace a
   * stored Secure cookie, and the panel warns for exactly that case (the
   * gateway cannot see cookie attributes and has no way to detect the
   * refused overwrite server-side).
   */
  async function handleSetCookieSecure(req, res) {
    const token = verifiedTokenOr401(req, res)
    if (token === undefined) return
    const changeIp = gateway.sourceIp(req)
    // Shared global auth budget (login, password change): a verified session
    // must not be able to hammer the record store either.
    if (!gateway.rateLimit.globalAuthAllowed(Date.now())) {
      authEvent('cookie-secure-change-failed', changeIp, 'rate-limited')
      return json(res, 429, { ok: false, error: 'rate-limited' })
    }

    if (cookieSecureOverrideStore === undefined) {
      return json(res, 400, { ok: false, error: 'storage-unavailable' })
    }

    const body = await readJson(req, res)
    if (body === undefined) return

    let mode
    let reset
    // Only `reset: true` means "drop the override"; `reset: false` is
    // treated like an absent flag, so the body must then carry a valid
    // mode — `{reset:false}` alone is an invalid request (400 below).
    if (body !== null && typeof body === 'object' && body.reset === true) {
      mode = undefined
      reset = true
    } else {
      mode = body?.mode
      reset = false
      // Same three-state rule as the config validator: lookalikes are
      // rejected, never coerced.
      if (mode !== 'auto' && mode !== true && mode !== false) {
        return json(res, 400, { ok: false, error: 'invalid-mode' })
      }
    }

    // Arming Secure from a plaintext entry is a self-lockout: the browser
    // refuses to store the Secure cookie, so every subsequent login
    // "succeeds" but holds no session. The panel already blocks this click;
    // this check is the curl-proof server-side half.
    if (mode === true && !requestIsSecure(req)) {
      return json(res, 400, { ok: false, error: 'force-secure-requires-tls' })
    }

    try {
      if (reset) {
        await cookieSecureOverrideStore.clear()
        panelOverride = null
        authEvent('cookie-secure-change', changeIp, 'reset')
      } else {
        // Persist first, then flip the live decision: a failed write must not
        // leave a memory-only override that silently disagrees with the next
        // boot.
        await cookieSecureOverrideStore.write(mode)
        panelOverride = mode
        authEvent('cookie-secure-change', changeIp, String(mode))
      }
      // One answer for both paths: report the now-effective policy and
      // REISSUE the caller's own session cookie under it, so the new Secure
      // attribute applies to THIS browser on the very next request instead of
      // at its next login. The browser accepts the overwrite only from a
      // SECURE origin — a plaintext entry cannot replace a stored Secure
      // cookie (the panel warns for that case; the gateway cannot see cookie
      // attributes, so it would never detect the refused overwrite).
      const effective = cookieSecureMode()
      return json(res, 200, {
        ok: true,
        cookieSecure: effective,
        cookieSecureSource: cookieSecureSource(),
      }, sessionCookie(token, secureForPolicy(effective, req), gateway.cookieName))
    } catch (err) {
      // The panel only reports the generic code; the console line is what
      // makes a failing record store (disk, permissions, service) debuggable.
      gateway.onError?.(err)
      return json(res, 500, { ok: false, error: 'storage-failed' })
    }
  }

  /**
   * GET /login-api/version — running version, repository link and the
   * new-version state for the settings panel.
   *
   * The registry is contacted only when someone asked for it:
   *   - `?refresh=1` is the panel's explicit "check now" button. A click by a
   *     signed-in user is consent for that one outbound request, so it works
   *     whatever `updateCheck` is set to.
   *   - otherwise, a request happens only if the operator enabled the
   *     automatic check (`updateCheck: true`); with it off (the default) this
   *     reports the last known result instead of reaching out.
   *
   * The lookup must never be able to break the response: `check()` is
   * contracted never to throw (lib/update-check.js), and the catch here is the
   * second line of defence — a panel that cannot hear about a new release
   * still shows the version and the link.
   */
  async function handleGetVersion(req, res) {
    const token = verifiedTokenOr401(req, res)
    if (token === undefined) return

    const refresh = new URL(req.url ?? '/', 'http://x').searchParams.get('refresh') === '1'
    let update = { latest: null, updateAvailable: null, checkedAt: null, error: null }
    if (gateway.updateChecker !== null) {
      try {
        if (refresh) update = await gateway.updateChecker.check({ force: true })
        else if (gateway.updateCheckAuto) update = await gateway.updateChecker.check()
        else update = gateway.updateChecker.lastKnown()
      } catch (err) {
        gateway.onError?.(err)
      }
    }
    // Typed const, same reason as serveSettings: the contract type must
    // actually check the literal, which an inline assertion would not.
    /** @type {import('../types/panel-contract.js').PanelVersionBody} */
    const body = {
      ok: true,
      version: gateway.versionInfo.version,
      repository: gateway.versionInfo.repository,
      update,
    }
    json(res, 200, body)
  }

  /**
   * POST /login-api/session-persistence — the panel's toggle for the optional
   * session-table persistence.
   *
   * Body: `{ enabled: boolean, password: string }`.
   *
   * This is the most security-sensitive write the panel owns: enabling it puts
   * live login tickets (sealed, but still 30-day bearer tokens) on disk. So it
   * is gated harder than the cookieSecure override:
   *   - a fully verified session (password AND 2FA when active), like every
   *     security-state change;
   *   - a FRESH password check, so a hijacked session cannot silently turn the
   *     feature on (or off) on its own. Wrong passwords count into the same
   *     per-address lockout as logins;
   *   - the choice is persisted BEFORE the live table is touched, so a failed
   *     record write can never leave a memory-only decision that disagrees
   *     with the next boot;
   *   - every attempt is audited (`session-persistence-change` /
   *     `-change-failed`), never carrying the password.
   *
   * Enabling writes the CURRENT in-memory sessions (never the file): tickets
   * the operator already revoked in this process must not come back. Disabling
   * deletes the file. A degraded apply (disk error) still answers 200 with
   * `durable: false` — the feature must never be able to lock anyone out.
   */
  async function handleSetSessionPersistence(req, res) {
    const token = verifiedTokenOr401(req, res)
    if (token === undefined) return
    // A session that still owes onboarding may not touch this: it logged in
    // with the one-time initial password, and while that credential is in use
    // nothing is persisted anyway (the canPersist gate) — letting it write the
    // record would only arm the feature to switch on by itself once the
    // password is replaced.
    if (gateway.sessions.isNeedsOnboarding(token)) {
      return json(res, 401, { ok: false, error: 'onboarding-required' })
    }
    const changeIp = gateway.sourceIp(req)
    // Shared global auth budget (login, password change): a verified session
    // must not be able to hammer the record store or scrypt either.
    if (!gateway.rateLimit.globalAuthAllowed(Date.now())) {
      authEvent('session-persistence-change-failed', changeIp, 'rate-limited')
      return json(res, 429, { ok: false, error: 'rate-limited' })
    }

    if (sessionPersistenceStore === undefined) {
      return json(res, 400, { ok: false, error: 'storage-unavailable' })
    }

    // Shared per-address lockout, read BEFORE the password check (and before
    // scrypt): a locked address must not keep guessing just because a guess is
    // right, exactly like /login/auth and /login/change.
    const lockedFor = lockedSeconds(changeIp)
    if (lockedFor > 0) {
      authEvent('session-persistence-change-failed', changeIp, 'too-many-attempts')
      return json(res, 429, { ok: false, error: 'too-many-attempts', retryAfterSeconds: lockedFor })
    }

    const body = await readJson(req, res)
    if (body === undefined) return

    const enabled = body?.enabled
    const password = body?.password
    // Lookalikes are rejected, never coerced: `'true'` / `1` / `null` must not
    // flip a security feature.
    if (typeof enabled !== 'boolean' || typeof password !== 'string' || password.length === 0) {
      authEvent('session-persistence-change-failed', changeIp, 'bad-payload')
      return json(res, 400, { ok: false, error: 'bad-payload' })
    }

    if (!await verifyPassword(password)) {
      // Wrong password counts toward the same per-address lockout as login
      // failures: a held session must not enable unlimited guessing.
      gateway.rateLimit.recordFailure(changeIp, Date.now())
      const entry = gateway.attempts.get(changeIp)
      if (entry !== undefined && entry.lockedUntil > Date.now()) {
        authEvent('session-persistence-change-failed', changeIp, 'too-many-attempts')
        return json(res, 429, {
          ok: false, error: 'too-many-attempts',
          retryAfterSeconds: retryAfterSeconds(entry.lockedUntil, Date.now()),
        })
      }
      authEvent('session-persistence-change-failed', changeIp, 'invalid-password')
      return json(res, 401, { ok: false, error: 'invalid-password' })
    }

    try {
      // Persist the DECISION first: a failed record write must not leave a
      // memory-only decision that silently disagrees with the next boot.
      await sessionPersistenceStore.write(enabled)
    } catch (err) {
      // The panel only reports the generic code; the console line is what
      // makes a failing record store (disk, permissions, service) debuggable.
      gateway.onError?.(err)
      authEvent('session-persistence-change-failed', changeIp, 'storage-failed')
      return json(res, 500, { ok: false, error: 'storage-failed' })
    }
    persistenceOverride = enabled

    // Apply to the live table. A false here is a DEGRADED state, not a failed
    // request: the sessions stay valid in memory, so the operator is never
    // locked out by a disk problem — the panel just says the file is not in
    // sync yet.
    const durable = gateway.applySessionPersistence(enabled)
    authEvent('session-persistence-change', changeIp, durable ? String(enabled) : `${String(enabled)}:degraded`)

    return json(res, 200, {
      ok: true,
      sessionPersistence: sessionPersistenceEnabled(),
      sessionPersistenceSource: sessionPersistenceSource(),
      durable,
    })
  }

  /**
   * Truncated rule list for the audit reason: the applied rules are the
   * point of the audit entry ("who trusted which ranges, when"), but the
   * reason field must stay a log line, not a payload.
   * @param {string[]} rules
   */
  const rulesAuditReason = (rules) => {
    const joined = rules.join(' ')
    return joined.length > 500 ? `${joined.slice(0, 500)}…` : joined
  }

  /**
   * POST /login-api/trusted-proxies — the panel's editor for the rules that
   * decide whether a forwarding header may be believed (lib/client-ip.js).
   *
   * Body: `{ proxies: string[], password }` or `{ reset: true, password }`.
   *
   * Gated exactly like the session-persistence write, for the same reason:
   * a wrong rule (e.g. trusting a range an attacker can connect from)
   * re-opens source spoofing, so
   *   - a fully verified session (password AND 2FA when active);
   *   - a FRESH password check — a hijacked session must not rewrite the
   *     trust list; wrong passwords count into the shared per-address
   *     lockout like every other credential check;
   *   - the list is validated BEFORE anything is written (address / CIDR /
   *     `loopback`, at most MAX_TRUSTED_PROXIES entries);
   *   - the record is written BEFORE the live list changes, so a failed
   *     record write can never leave a memory-only trust decision that
   *     disagrees with the next boot;
   *   - every attempt is audited (`trusted-proxies-change` /
   *     `-change-failed`), the success reason carrying the applied rules.
   */
  async function handleSetTrustedProxies(req, res) {
    const token = verifiedTokenOr401(req, res)
    if (token === undefined) return
    if (gateway.sessions.isNeedsOnboarding(token)) {
      return json(res, 401, { ok: false, error: 'onboarding-required' })
    }
    const changeIp = gateway.sourceIp(req)
    if (!gateway.rateLimit.globalAuthAllowed(Date.now())) {
      authEvent('trusted-proxies-change-failed', changeIp, 'rate-limited')
      return json(res, 429, { ok: false, error: 'rate-limited' })
    }
    if (trustedProxiesOverrideStore === undefined) {
      authEvent('trusted-proxies-change-failed', changeIp, 'storage-unavailable')
      return json(res, 400, { ok: false, error: 'storage-unavailable' })
    }
    // Shared per-address lockout, read BEFORE the password check (and before
    // scrypt): a locked address must not keep guessing just because a guess
    // is right, exactly like /login/auth and /login/change.
    const lockedFor = lockedSeconds(changeIp)
    if (lockedFor > 0) {
      authEvent('trusted-proxies-change-failed', changeIp, 'too-many-attempts')
      return json(res, 429, { ok: false, error: 'too-many-attempts', retryAfterSeconds: lockedFor })
    }

    // Serialize writes: a concurrent save/reset must not observe a
    // half-applied `proxyOverride` and answer from memory state that does
    // not match the record yet (the cookieName route guards the same way).
    if (trustedProxiesChangeInFlight) {
      authEvent('trusted-proxies-change-failed', changeIp, 'change-in-progress')
      return json(res, 409, { ok: false, error: 'change-in-progress' })
    }
    trustedProxiesChangeInFlight = true

    try {
      const body = await readJson(req, res)
      if (body === undefined) return
      const password = body?.password
      if (typeof password !== 'string' || password.length === 0) {
        authEvent('trusted-proxies-change-failed', changeIp, 'bad-payload')
        return json(res, 400, { ok: false, error: 'bad-payload' })
      }
      const reset = body?.reset === true
      /** @type {string[]|null} null only on reset */
      let requested = null
      if (!reset) {
        // A save must carry the list: a missing `proxies` is a malformed
        // payload, NOT "clear every rule" (that is what `reset` is for).
        if (body?.proxies === undefined) {
          authEvent('trusted-proxies-change-failed', changeIp, 'bad-payload')
          return json(res, 400, { ok: false, error: 'bad-payload' })
        }
        try {
          requested = normalizeTrustedProxies(body?.proxies)
        } catch {
          // The schema message stays server-side (it is not a page string);
          // the panel shows its own per-code copy from this machine code.
          authEvent('trusted-proxies-change-failed', changeIp, 'invalid-rule')
          return json(res, 400, { ok: false, error: 'invalid-rule' })
        }
      }

      if (!await verifyPassword(password)) {
        gateway.rateLimit.recordFailure(changeIp, Date.now())
        const entry = gateway.attempts.get(changeIp)
        if (entry !== undefined && entry.lockedUntil > Date.now()) {
          authEvent('trusted-proxies-change-failed', changeIp, 'too-many-attempts')
          return json(res, 429, {
            ok: false, error: 'too-many-attempts',
            retryAfterSeconds: retryAfterSeconds(entry.lockedUntil, Date.now()),
          })
        }
        authEvent('trusted-proxies-change-failed', changeIp, 'invalid-password')
        return json(res, 401, { ok: false, error: 'invalid-password' })
      }

      const sameRules = (a, b) => a.length === b.length && a.every((rule) => b.includes(rule))
      // Saving the deployment list IS the deployment config: clear the override
      // instead of pinning a duplicate of it (the cookieName call does the
      // same), and a reset with no override — or a save that changes nothing —
      // never touches the record.
      const nextOverride = reset || sameRules(requested, gateway.deploymentTrustedProxies)
        ? null
        : requested
      // Only a save equal to the CURRENT override may skip the record write:
      // memory then provably matches the disk (it changes only after a
      // successful write or a successful startup read). A reset — or a save
      // equal to the deployment rules — must NEVER branch on memory: a failed
      // startup read degrades to null while a stale record may still sit on
      // disk, and skipping clear() would resurrect it at the next boot.
      const unchanged = nextOverride !== null
        && proxyOverride !== null
        && sameRules(nextOverride, proxyOverride)
      if (unchanged) {
        authEvent('trusted-proxies-change', changeIp, 'unchanged')
        return json(res, 200, {
          ok: true, trustedProxies: trustedProxiesEffective(), trustedProxiesSource: trustedProxiesSource(),
        })
      }

      try {
        // Persist BEFORE applying: a failed record write must not leave a
        // memory-only trust decision that disagrees with the next boot.
        if (nextOverride === null) await trustedProxiesOverrideStore.clear()
        else await trustedProxiesOverrideStore.write(nextOverride)
      } catch (err) {
        gateway.onError?.(err)
        authEvent('trusted-proxies-change-failed', changeIp, 'storage-failed')
        return json(res, 500, { ok: false, error: 'storage-failed' })
      }
      proxyOverride = nextOverride
      gateway.setTrustedProxies(trustedProxiesEffective())
      authEvent('trusted-proxies-change', changeIp,
        nextOverride === null ? 'override-cleared' : rulesAuditReason(nextOverride))

      return json(res, 200, {
        ok: true, trustedProxies: trustedProxiesEffective(), trustedProxiesSource: trustedProxiesSource(),
      })
    } finally {
      trustedProxiesChangeInFlight = false
    }
  }

  return {
    cookieSecureMode,
    cookieSecureSource,
    sessionPersistenceEnabled,
    sessionPersistenceSource,
    trustedProxiesEffective,
    trustedProxiesSource,
    serveSettings,
    serveSessionProbe,
    handleSetCookieName,
    handleSetCookieSecure,
    handleSetSessionPersistence,
    handleSetTrustedProxies,
    handleGetVersion,
  }
}
