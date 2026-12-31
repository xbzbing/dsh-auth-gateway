/**
 * Login gateway: the single external HTTP/WebSocket surface.
 *
 * Every request passes the auth check first; authenticated traffic is
 * forwarded verbatim (Host/Origin headers preserved — the internal trust
 * fence depends on them) to the upstream dsh webserver. Unauthenticated
 * requests are refused: API/XHR requests (the /api namespace, configured
 * `apiPrefixes`, or requests whose headers declare a non-HTML/non-navigation
 * shape) answer 401 JSON, page navigations redirect to /login, WebSocket
 * upgrades are rejected by destroying the socket.
 *
 * Pure node:http, zero dependencies.
 */

import http from 'node:http'
import { resolve } from 'node:path'
import { URL } from 'node:url'
import { isReservedPublicPath, normalizeApiPrefixes } from './config.js'
import { SessionStore, sessionCookie, expiredCookie, tokenFromCookieHeader, requestIsSecure, secureForPolicy, isValidCookieName } from './auth.js'
import { createSessionPersistence, credentialBinding, sameBinding } from './session-store.js'
import { dshHome } from './paths.js'
import { setPassword, verifyPassword, isInitialPassword, hasPassword } from './store.js'
import { validatePasswordStrength } from './policy.js'
import { loginPageHtml } from './login-page.js'
import { onboardingPageHtml, onboardingPasswordPageHtml } from './onboarding-page.js'
import { sendHtml } from './page-shell.js'
import { hasOTP, getOTPStatus, getOTPSecret, getLastCounter, setLastCounter, verifyAndUseBackupCode } from './otp-store.js'
import { OTPCryptoError } from './otp-crypto.js'
import { verifyTOTP } from './totp.js'
import { createOTPRoutes } from './gateway-otp.js'
import { createPanelApi } from './gateway-panel-api.js'
import { pageLocale } from './locale.js'
import { createForwarder, normalizeForwardPath, lanAddresses } from './forward.js'
import { createRateLimiter, retryAfterSeconds } from './rate-limit.js'
import { resolveClientIp, normalizeTrustedProxies, normalizeProxyHeader } from './client-ip.js'

export { lanAddresses }

const MAX_BODY_BYTES = 1024 * 1024 // auth payloads are tiny; bound the read

/**
 * Session tables handed across SAME-PROCESS re-applies.
 *
 * One slot per home, owned by the most recent startup. Only its close may
 * publish a short-lived hand-off; the next startup consumes it, match or not.
 * A fresh process has no slots. Only the sealed file survives a real restart.
 * @typedef {{key: string, binding: import('./session-store.js').CredentialBinding,
 *   rows: Map<string, import('./auth.js').Session>, expires: number, timer: NodeJS.Timeout}} Handoff
 */
const HANDOFF_MS = 5_000
/** @type {Map<string, {handoff?: Handoff}>} */
const carriedSessionTables = new Map()

/**
 * Forget every carried table — test utility that simulates a fresh process
 * (module scope starts empty after a real restart).
 */
export function clearCarriedSessionTables() {
  for (const slot of carriedSessionTables.values()) clearTimeout(slot.handoff?.timer)
  carriedSessionTables.clear()
}

/** One gateway instance bound to a listen address and an upstream target. */
export class LoginGateway {
  /**
   * Process-level error sink. The plugin entry assigns it AFTER construction
   * (index.js) and every call site uses the optional form, so an instance whose
   * sink was never wired is a no-op.
   * @type {((err: unknown) => void) | undefined}
   */
  onError

  /**
   * @param {object} options
   * @param {string} options.listenHost - external bind host (usually 0.0.0.0)
   * @param {number} options.listenPort - external port (usually the original web port)
   * @param {string} options.upstreamHost - internal dsh webserver host (127.0.0.1)
   * @param {number} options.upstreamPort - internal dsh webserver port
   * @param {string} [options.basePath='/'] - deployment sub-path the gateway
   *   serves under ('/' → root, '/dsh' → '/dsh'), normalized to the stripped
   *   prefix used for page links and basePath stripping in #route.
   * @param {string} [options.cookieName='dsh_auth'] - session cookie name.
   *   Browsers scope cookies by host, not port, so several gateway instances
   *   on the same hostname (e.g. as:3080 and as:3081 in separate containers)
   *   that share the default name overwrite each other's session; give each
   *   instance its own name to isolate them (config `cookieName`).
   * @param {import('./session-store.js').CookieNameOverride|null} [options.cookieNameOverride] -
   *   panel-owned session-cookie name and monotonic epoch read from the
   *   credential record before startup (null = no record; the deployment
   *   config rules).
   * @param {{read: () => Promise<import('./session-store.js').CookieNameOverride|null>, write: (state: import('./session-store.js').CookieNameOverride) => Promise<void>}} [options.cookieNameOverrideStore] -
   *   persistence half of the cookie-name override; when absent the POST
   *   route reports storage unavailable (the panel still renders the action
   *   and surfaces the server error).
   * @param {object} [options.policy] - password strength and lockout policy
   *   (resolved plugin config: minPasswordLength, requireMixedCase,
   *   maxLoginFailures, lockMinutes).
   * @param {object} [options.otp] - OTP/TOTP settings (resolved plugin config:
   *   otpIssuer, otpDigits, otpPeriod, otpWindow, backupCodeCount,
   *   backupCodeLength), read live by gateway-otp.js.
   * @param {'auto'|boolean} [options.cookieSecure] - whether session cookies
   *   carry Secure: 'auto' follows each request's transport (TLS socket or
   *   X-Forwarded-Proto: https), true/false pin the attribute (config
   *   `cookieSecure`; default 'auto').
   * @param {'auto'|true|false|null} [options.cookieSecureOverride] - panel-owned
   *   Secure policy (credential record read at plugin start; null = none).
   *   Owned by gateway-panel-api.js, which also persists it via
   *   `cookieSecureOverrideStore`.
   * @param {{read: () => Promise<'auto'|true|false|null>,
   *   write: (mode: 'auto'|true|false) => Promise<void>,
   *   clear: () => Promise<void>}} [options.cookieSecureOverrideStore] -
   *   persistence half of the panel-owned override (the plugin wires it to a
   *   credential record); absent → the POST route reports storage unavailable
   *   (the panel still renders the action and surfaces the server error).
   * @param {boolean} [options.sessionPersistence=false] - deployment default
   *   for the optional session table persistence (config `sessionPersistence`;
   *   OFF by default, so a restart still signs everyone out).
   * @param {boolean|null} [options.sessionPersistenceOverride] - panel-owned
   *   value read from the credential record at plugin start (null = none).
   * @param {{read: () => Promise<boolean|null>,
   *   write: (enabled: boolean) => Promise<void>}} [options.sessionPersistenceStore] -
   *   persistence half of that override; absent → the POST route reports
   *   storage unavailable (the panel still renders the action).
   * @param {() => (Buffer | undefined)} [options.upstreamSecretReader] - sync
   *   source of the upstream browser-auth signing secret (wired by the
   *   plugin entry from ctx.credentials). dsh <= 0.2.2 only.
   * @param {{ attach: (headers: Record<string, unknown>) => void }} [options.upstreamCredential] -
   *   provider-mode upstream credential (dsh >= 0.2.3, lib/upstream-provider.js);
   *   when set the secret reader is never consulted.
   * @param {string[]} [options.publicPaths] - exact anonymous upstream paths
   *   (default ['/oauth/callback']); lib/config.js validates them for the
   *   plugin, this constructor re-checks direct callers.
   * @param {string[]|string} [options.apiPrefixes] - extra basePath-stripped path
   *   prefixes as an array or comma-separated string (default []). Matching
   *   protected paths answer 401 JSON instead of redirecting to a login page.
   * @param {string[]|string} [options.trustedProxies=[]] - trusted reverse
   *   proxy RULES (config `trustedProxies`; default [] = no forwarding header
   *   is ever read): addresses, CIDR ranges or `loopback`. Only a request
   *   whose direct socket peer matches a rule may have its forwarding chain
   *   believed — see lib/client-ip.js for the walk and why a forged header
   *   still loses behind a conforming proxy.
   * @param {string[]|null} [options.trustedProxiesOverride=null] - panel-owned
   *   rule list read from the credential record at plugin start (null = none;
   *   the deployment config rules). Owned by gateway-panel-api.js.
   * @param {{read: () => Promise<string[]|null>, write: (rules: string[]) => Promise<void>, clear: () => Promise<void>}} [options.trustedProxiesOverrideStore]
   *   persistence half of the panel override (wired by the plugin entry to
   *   ctx.credentials record 'dsh-auth-gateway/proxy-trust'); absent → the
   *   POST route reports storage unavailable.
   * @param {'x-forwarded-for'|'x-real-ip'} [options.trustedProxyHeader='x-forwarded-for'] -
   *   the ONE forwarding header this deployment treats as trustworthy (config
   *   `trustedProxyHeader`); the other header is never read (lib/client-ip.js).
   * @param {() => ('zh'|'en'|undefined)} [options.localePreference] - current
   *   dsh UI language (lib/locale.js); undefined lets Accept-Language decide.
   * @param {{version: string, repository: string}} [options.versionInfo] -
   *   running plugin identity, shown in the settings panel (lib/version.js).
   * @param {object} [options.updateChecker] - new-version checker
   *   (lib/update-check.js); absent → the panel reports no update state and
   *   no outbound request is ever made.
   * @param {boolean} [options.updateCheckAuto] - whether opening the panel
   *   may itself trigger a check (`updateCheck` config; default false). The
   *   panel's explicit `?refresh=1` action works either way.
   */
  constructor({ listenHost, listenPort, upstreamHost, upstreamPort, basePath = '/', cookieName = 'dsh_auth', cookieNameOverride, cookieNameOverrideStore, policy = {}, otp = {}, cookieSecure = 'auto', cookieSecureOverride, cookieSecureOverrideStore, sessionPersistence = false, sessionPersistenceOverride, sessionPersistenceStore, publicPaths = ['/oauth/callback'], apiPrefixes, trustedProxies = [], trustedProxiesOverride = null, trustedProxiesOverrideStore, trustedProxyHeader = 'x-forwarded-for', upstreamSecretReader, upstreamCredential, localePreference = () => undefined, versionInfo, updateChecker, updateCheckAuto = false }) {
    this.listenHost = listenHost
    this.listenPort = listenPort
    this.upstreamHost = upstreamHost
    this.upstreamPort = upstreamPort
    if (!isValidCookieName(cookieName)) {
      throw new Error(`dsh-auth-gateway: cookieName must be a valid cookie name (got ${JSON.stringify(cookieName)})`)
    }
    this.cookieName = cookieName
    // The deployment value is the fallback for the panel override. It is also
    // the only name under which a legacy sessions.json (no cookie binding)
    // may be restored (with generation 0); a panel override or later reset
    // must never resurrect those tickets.
    this.deploymentCookieName = cookieName
    // Monotonic cookie-name epoch: 0 until a panel change is recorded, then
    // the persisted generation; null when that record is unreadable. The
    // panel API adopts the startup value and increments it on every effective
    // name change, so a rename A → B → A cannot match an old A table again.
    this.cookieNameGeneration = 0
    // Cookie Secure policy: the composition value ('auto' | true | false)
    // normalized like the plugin Config validator does — only the booleans
    // pin, everything else auto-follows.
    this.cookieSecure = cookieSecure === true || cookieSecure === false ? cookieSecure : 'auto'
    // Normalize: '/' → '' (empty), '/dsh' → '/dsh', '/dsh/' → '/dsh'
    // Concatenation uses this.basePath + '/path', so root produces '/path' naturally
    const stripped = basePath.replace(/^\/+|\/+$/g, '')
    this.basePath = stripped === '' ? '' : '/' + stripped
    this.policy = policy
    this.otp = otp
    this.localePreference = localePreference
    // Trusted-proxy rules (config `trustedProxies`, default []): the ONE list
    // that decides whether a forwarding header may be believed
    // (lib/client-ip.js). Kept apart from the panel override so the settings
    // card can always offer "restore the deployment config". Initialized
    // BEFORE createPanelApi below, which applies a persisted override on top.
    this.deploymentTrustedProxies = normalizeTrustedProxies(trustedProxies)
    this.trustedProxies = this.deploymentTrustedProxies
    // The ONE forwarding header believed for this deployment (config
    // `trustedProxyHeader`); the other is never read — see lib/client-ip.js.
    this.trustedProxyHeader = normalizeProxyHeader(trustedProxyHeader)
    // Plugin identity for the settings panel. Defaults keep a gateway built
    // without them (tests, embedders) serving a well-formed response.
    this.versionInfo = {
      version: versionInfo?.version ?? 'unknown',
      repository: versionInfo?.repository ?? '',
    }
    this.updateChecker = updateChecker ?? null
    this.updateCheckAuto = updateCheckAuto === true
    // Persistence failures are security events, not noise: a revocation that
    // could not be recorded leaves a ticket on disk that the next boot would
    // restore. The store reports through this sink; the audit trail and the
    // console both get the line (see index.js).
    //
    // The file half is created ONCE and handed to the store even while the
    // feature is OFF: the store needs it to delete a table left behind by an
    // earlier ON state (a stale file must never be restored by a later boot).
    // `restorePersistedSessions()` decides the initial switch right before the
    // listener starts, after the plugin wired both sinks.
    this.sessionPersistence = this.#newSessionPersistence()
    this.sessions = new SessionStore({
      persistence: this.sessionPersistence,
      persistenceEnabled: false,
      onPersistError: (err, op) => {
        this.#authEvent('session-persist-failed', 'local', op)
        this.onError?.(err)
      },
    })
    // Anti-brute-force state machine (lib/rate-limit.js). The maps stay
    // reachable under the historical names — public only so tests can
    // simulate lock expiry and window rollover; not part of the API.
    this.rateLimit = createRateLimiter(policy, (payload) => this.onSecurityEvent?.(payload))
    this.attempts = this.rateLimit.attempts
    this.otpWindows = this.rateLimit.otpWindows
    /**
     * Security-event sink, set by the plugin: fires on lockouts and global
     * rate-limit exhaustion with a JSON-safe payload ({kind, ...}). The
     * plugin logs it and emits it as a Cordis event.
     * @type {(payload: object) => void | undefined}
     */
    this.onSecurityEvent = undefined
    /**
     * Auth-audit sink, set by the plugin: fires on login success/failure,
     * logout and password change with a JSON-safe payload
     * ({kind, ip, reason?}). Never includes credentials or tokens.
     * @type {(payload: object) => void | undefined}
     */
    this.onAuthEvent = undefined
    /**
     * Config-warning sink, set by the plugin: fires when the deployment
     * config and the live connection contradict each other (forced
     * cookieSecure over a plain-HTTP link). The plugin prints it to the
     * console — ctx.logger alone stays in the in-memory buffer.
     * @type {(warning: Error) => void | undefined}
     */
    this.onConfigWarning = undefined
    // OTP routes live in gateway-otp.js; the private helpers they need are
    // bound here (a separate module cannot call #-private methods).
    this.otpRoutes = createOTPRoutes(this, {
      json: (res, status, body, cookie) => this.#json(res, status, body, cookie),
      readJson: (req, res) => this.#readJson(req, res),
      verifiedTokenOr401: (req, res) => this.#verifiedTokenOr401(req, res),
      otpVerifyAllowed: (address, now) => this.rateLimit.otpVerifyAllowed(address, now),
      recordOtpFailure: (address, now) => this.rateLimit.recordFailure(address, now),
      recordFailure: (address, now) => this.rateLimit.recordFailure(address, now),
      verifyOtp: (secret, code, address) => this.#verifyOtp(secret, code, address),
      otpActive: () => this.#otpActive(),
      localeFor: (req) => this.#pageLocale(req),
      authEvent: (kind, ip, reason) => this.#authEvent(kind, ip, reason),
      secureCookie: (req) => this.#secureCookie(req),
      lockedSeconds: (address) => this.#lockedSeconds(address),
    })
    // Panel API lives in gateway-panel-api.js; the private helpers it needs
    // are bound here (a separate module cannot call #-private methods). It
    // also OWNS the cookieName / cookieSecure runtime overrides (panel-written,
    // persisted through the plugin's credential record) — cookie minting and
    // cookie-name binding below consult the effective values.
    this.panelApi = createPanelApi(this, {
      json: (res, status, body, cookie) => this.#json(res, status, body, cookie),
      readJson: (req, res) => this.#readJson(req, res),
      verifiedTokenOr401: (req, res) => this.#verifiedTokenOr401(req, res),
      authEvent: (kind, ip, reason) => this.#authEvent(kind, ip, reason),
      otpActive: () => this.#otpActive(),
      lockedSeconds: (address) => this.#lockedSeconds(address),
    }, {
      cookieNameOverride, cookieNameOverrideStore, cookieSecureOverride, cookieSecureOverrideStore,
      sessionPersistence, sessionPersistenceOverride, sessionPersistenceStore,
      trustedProxiesOverride, trustedProxiesOverrideStore,
    })
    // Session persistence is decided by the panel API (override beats the
    // deployment config), but it is NOT applied here: the constructor runs
    // before the plugin wires `onError` / `onAuthEvent`, so restoring here
    // would discard a stale table in complete silence. index.js calls
    // {@link LoginGateway#restorePersistedSessions} right before `start()`,
    // once both sinks are live.
    this.forwarder = createForwarder({
      upstreamHost,
      upstreamPort,
      upstreamSecretReader,
      upstreamCredential,
      onError: (err) => { this.onError?.(err) },
    })
    this.#registerPublicPaths(publicPaths)
    this.apiPrefixes = normalizeApiPrefixes(apiPrefixes)
    this.server = http.createServer((req, res) => this.#handleHttp(req, res))
    this.server.on('upgrade', (req, socket, head) => this.#handleUpgrade(req, socket, head))
    this.server.on('error', (err) => { this.onError?.(err) })
  }

  /**
   * Source address of a request — the ONE spelling used everywhere a client
   * address matters: the audit-log `ip`, the per-address lockout key and the
   * OTP window key (gateway-otp.js and gateway-panel-api.js call this too, so
   * the keys can never drift apart).
   *
   * The socket peer, unless that peer is a configured `trustedProxies` entry —
   * then the client address the proxy chain reports in `x-forwarded-for`
   * (rightmost untrusted hop). See lib/client-ip.js for the walk and why a
   * forged header still loses behind a conforming proxy.
   *
   * @param {import('node:http').IncomingMessage} req
   * @returns {string} client address, or 'unknown' when the socket has none
   */
  sourceIp(req) {
    return resolveClientIp(req, this.trustedProxies, this.trustedProxyHeader)
  }

  /**
   * Replace the LIVE trusted-proxy rule list (the settings panel's write
   * path). Re-validated here — a direct caller (tests, an in-process
   * embedder) bypasses the plugin schema, so fail loud instead of trusting a
   * malformed rule.
   *
   * @param {string[]|string} rules - address / CIDR / `loopback` rules
   */
  setTrustedProxies(rules) {
    this.trustedProxies = normalizeTrustedProxies(rules)
  }

  /**
   * Normalize `publicPaths` and register the anonymous handshake routes —
   * the one place that owns the "anonymous upstream path" boundary.
   * @param {string[]} publicPaths - raw exemptions from the plugin config.
   */
  #registerPublicPaths(publicPaths) {
    /**
     * Anonymous handshake paths (see lib/config.js `publicPaths`): exact paths
     * the upstream owns and validates itself. Kept as a normalized array so the
     * schema-default test can compare it with the plugin Config default.
     * @type {string[]}
     */
    // `lib/config.js` is the authoritative validator and refuses malformed or
    // reserved entries at load. A direct caller (tests, an in-process embedder)
    // bypasses that boundary, so fail LOUD here instead of silently dropping an
    // entry: a dropped exemption makes account login stall at "waiting for
    // sign-in" with no explanation — exactly the failure this field exists to
    // fix. (`onConfigWarning` is not an option: the plugin wires it only after
    // this constructor returns.) A trailing '*' would be a PREFIX match in
    // #route, which is the wildcard the exemption must never allow.
    this.publicPaths = (Array.isArray(publicPaths) ? publicPaths : []).map((path) => {
      if (typeof path !== 'string' || !path.startsWith('/') || path.includes('*') || isReservedPublicPath(path)) {
        throw new Error(
          `dsh-auth-gateway: publicPaths entry ${JSON.stringify(path)} is not a valid exemption — pass `
          + 'upstream-owned handshake paths only (e.g. \'/oauth/callback\'); lib/config.js enforces this for '
          + 'the plugin at load',
        )
      }
      return path
    })
    // 匿名可达的上游握手路径（lib/config.js 的 publicPaths，默认
    // ['/oauth/callback']）：dsh 账号登录的回调由平台作为**跨站顶层导航**回跳，
    // 浏览器不会在这类导航里带上网关会话 Cookie，请求必然匿名到达——落在认证
    // 门后面就永远进不了上游（表现为账号始终登录不上、平台侧 authorize_id 已被
    // 消费）。因此这里按「精确路径 + GET」在门禁之前转发，并显式不铸上游
    // bearer：上游对这类握手端点本就不设浏览器认证门禁（dsh <= 0.2.2 是不读
    // Host 的精确路由；0.2.3-alpha.1 起改为路由准入之前的 webserver/request
    // 监听器），匿名流量不该运输全权 cookie。0.2.3 的监听器要求
    // `Host === 发起登录时的浏览器 origin`，所以这条转发保留浏览器的回环 Host
    // （非回环 Host 照旧改写，见 lib/forward.js isLoopbackAuthority）。安全由
    // 上游自己负责——账号登录回调用 state + PKCE 校验，见 docs/zh|en/SECURITY.md。
    for (const path of this.publicPaths) {
      this.#routes.push(['GET', path, (req, res) => this.#forward(req, res, { upstreamAuth: false, preserveLoopbackHost: true })])
    }
  }

  /** Set once the "handshake lost its Upgrade header" warning has been
   *  emitted, so a retrying client cannot flood the log; see #handleHttp. */
  #mangledUpgradeWarned = false

  /** HTTP handlers currently inside #handleHttp (teardown drains them). */
  #inFlight = 0

  /** Resolvers waiting for #inFlight to reach zero; see #drain. */
  #drainWaiters = []

  /** Bind and listen. Rejects (fail loud) when the port is taken. */
  start() {
    return new Promise((resolve, reject) => {
      this.server.once('error', reject)
      this.server.listen(this.listenPort, this.listenHost, () => {
        this.server.off('error', reject)
        resolve()
      })
    })
  }

  /**
   * Close the listener (and current connections) and retire the session table.
   *
   * Closing the listener alone is not enough for a same-process re-apply:
   * a handler that is already past the gate keeps running (a login is waiting
   * on scrypt), then issues a token and writes the session file — after the
   * next gateway instance has restored it. So teardown waits (bounded) for the
   * handlers it admitted, and the store is frozen afterwards so a straggler
   * that escaped the count still cannot write.
   */
  async close() {
    await new Promise((resolve) => {
      this.server.close(() => resolve())
      this.server.closeAllConnections()
    })
    await this.#drain(2000)
    if (!this.sessions.freeze() || carriedSessionTables.get(this.#home) !== this.#slot) return
    const binding = credentialBinding(this.cookieName, this.cookieNameGeneration)
    if (this.#inFlight || this.#home !== resolve(dshHome()) || !binding
      || (this.sessions.sessions.size && !sameBinding(binding, this.sessions.binding))) {
      carriedSessionTables.delete(this.#home)
      return
    }
    const home = this.#home
    carriedSessionTables.set(home, { handoff: {
      key: this.#carryKey(), binding, rows: structuredClone(this.sessions.sessions),
      expires: Date.now() + HANDOFF_MS,
      timer: setTimeout(() => carriedSessionTables.delete(home), HANDOFF_MS).unref(),
    } })
  }

  #home = resolve(dshHome())
  /** @type {{handoff?: Handoff}|null} */
  #slot = null

  #carryKey() {
    return JSON.stringify([this.listenHost, this.listenPort, this.basePath, this.cookieName])
  }

  /**
   * Wait until no admitted HTTP handler is running, bounded so a client that
   * never finishes its request cannot stall teardown.
   * @param {number} timeoutMs
   * @returns {Promise<void>}
   */
  #drain(timeoutMs) {
    if (this.#inFlight === 0) return Promise.resolve()
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, timeoutMs)
      // The timer must not keep the process alive on its own.
      if (typeof timer.unref === 'function') timer.unref()
      this.#drainWaiters.push(() => { clearTimeout(timer); resolve() })
    })
  }

  /** Host:port of the bound socket, for diagnostics. */
  address() {
    return this.server.address()
  }

  /** Global auth rate-limit window (read-only view of the limiter's state;
   *  tests mutate its fields to roll the window over). */
  get globalAuth() {
    return this.rateLimit.globalAuth
  }

  // ── HTTP ──────────────────────────────────────────────────────────────

  /**
   * Every route the gateway answers itself: [method, pattern, handler], with
   * a trailing `*` marking a prefix match. Keep the `/` in the pattern
   * (`/assets/*`): the marker matches verbatim, so that spelling covers whole
   * path segments only, while a hypothetical `/otp*` would also swallow
   * `/otpX`. Anything not listed falls through to the auth gate in #route.
   * Built once — the handlers close over `this`.
   *
   * The comments are the routing security rationale (why a path lives under
   * this prefix, what may reach it unauthenticated), not decoration.
   *
   * @type {Array<[string, string, (req: http.IncomingMessage, res: http.ServerResponse) => void]>}
   */
  #routes = [
    // Auth API + login page are served directly by the gateway.
    ['GET', '/login', (req, res) => this.#serveLoginPage(req, res)],
    ['POST', '/login/auth', (req, res) => this.#handleAuth(req, res)],
    ['POST', '/login/change', (req, res) => this.#handleChange(req, res)],
    ['POST', '/login/logout', (req, res) => this.#handleLogout(req, res)],

    // Settings API — under a plugin-specific prefix: dsh reserves /api/* for
    // its own RPC namespace (dsh-client-connection), so a bare /api/settings
    // could shadow a future internal method. Reads are read-only (the plugin
    // config is boot-time composition); runtime-tunable overrides — cookieName,
    // cookieSecure and sessionPersistence — each have their own POST route
    // below, persisted through the plugin's credential record (see index.js).
    ['GET', '/login-api/settings', (req, res) => this.panelApi.serveSettings(req, res)],
    // Session probe for the login page's post-login self-check (see
    // buildScript in lib/login-page.js): 200 whenever the presented cookie
    // names a LIVE session — onboarding sessions included, because the only
    // question is "did the cookie take?". A 401 after a successful login
    // means the browser refused to keep the Set-Cookie (the plain-HTTP
    // entry colliding with an HTTPS entry's Secure cookie), and the login
    // page says so instead of looping back to /login.
    ['GET', '/login-api/session', (req, res) => this.panelApi.serveSessionProbe(req, res)],
    ['POST', '/login-api/cookie-secure', (req, res) => this.panelApi.handleSetCookieSecure(req, res)],
    ['POST', '/login-api/cookie-name', (req, res) => this.panelApi.handleSetCookieName(req, res)],
    // Session persistence toggle. Same gate as every other security-state
    // change (fully verified session), plus a fresh password check: flipping
    // it decides whether live login tickets may be written to disk.
    ['POST', '/login-api/session-persistence', (req, res) => this.panelApi.handleSetSessionPersistence(req, res)],
    // Trusted-proxy rules: same session gate as /login-api/settings; the
    // handler additionally demands a fresh password (it decides whether a
    // forwarding header may be believed — see lib/client-ip.js).
    ['POST', '/login-api/trusted-proxies', (req, res) => this.panelApi.handleSetTrustedProxies(req, res)],
    // Version / update notice for the settings panel. Same plugin-specific
    // prefix and the same session gate as /login-api/settings: the panel is
    // only reachable behind authentication, so this exposes nothing a
    // logged-out visitor can read. The response always carries the running
    // version and repository; `update` is the cached registry verdict (see
    // lib/update-check.js) and is disabled rather than failing when the
    // check is off or the registry is unreachable.
    ['GET', '/login-api/version', (req, res) => this.panelApi.handleGetVersion(req, res)],

    // OTP routes (handlers in gateway-otp.js)
    ['GET', '/otp/setup', (req, res) => this.otpRoutes.serveSetupPage(req, res)],
    ['POST', '/otp/enable', (req, res) => this.otpRoutes.handleEnable(req, res)],
    ['POST', '/otp/verify-setup', (req, res) => this.otpRoutes.handleVerifySetup(req, res)],
    ['GET', '/otp/verify', (req, res) => this.otpRoutes.serveVerifyPage(req, res)],
    ['POST', '/otp/verify', (req, res) => this.otpRoutes.handleVerify(req, res)],
    ['POST', '/otp/verify-backup', (req, res) => this.otpRoutes.handleVerifyBackup(req, res)],
    ['POST', '/otp/disable', (req, res) => this.otpRoutes.handleDisable(req, res)],

    ['GET', '/onboarding', (req, res) => this.#serveOnboardingPage(req, res)],
    ['GET', '/onboarding/password', (req, res) => this.#serveOnboardingPasswordPage(req, res)],

    // PWA 公开源与静态资产：manifest/favicon/assets 由浏览器作为页面子资源加载，
    // 均不含敏感信息，必须放行（不携带会话 cookie 的场景同样适用）。
    // 这些请求发生在认证门之前，因此显式不携带铸出的 upstream cookie：
    // 匿名请求不该运输全权 bearer（upstream 对这些路径本就向匿名浏览器
    // 直接出静态文件，此处属纵深防御）。
    ['GET', '/manifest.webmanifest', (req, res) => this.#forward(req, res, { upstreamAuth: false })],
    ['GET', '/favicon.svg', (req, res) => this.#forward(req, res, { upstreamAuth: false })],
    ['GET', '/assets/*', (req, res) => this.#forward(req, res, { upstreamAuth: false })],
  ]

  /**
   * One-shot operator warning for a WebSocket handshake whose `Upgrade`
   * header was stripped in transit (see #handleHttp). Logged at most once per
   * gateway instance: the client retries its mux socket on a backoff, and a
   * per-attempt warn would flood dsh's ring-buffer log.
   */
  #warnMangledUpgrade() {
    if (this.#mangledUpgradeWarned) return
    this.#mangledUpgradeWarned = true
    this.onError?.(new Error(
      'WebSocket 握手缺少 Upgrade 头——前面的反向代理没有转发 Upgrade/Connection，'
      + '握手被降级成普通 HTTP GET。请在该 location 上配置 '
      + 'proxy_http_version 1.1 + proxy_set_header Upgrade $http_upgrade + '
      + 'proxy_set_header Connection $connection_upgrade；'
      + '详见 docs/zh|en/NGINX-DEPLOYMENT.md 与 docs/zh|en/TROUBLESHOOTING.md 第 7 节',
    ))
  }

  /**
   * @param {http.IncomingMessage} req
   * @param {http.ServerResponse} res
   */
  async #handleHttp(req, res) {
    // A WebSocket handshake that arrives WITHOUT `Upgrade` is not a WebSocket
    // any more: Node never fires the server's 'upgrade' event, so the request
    // would fall through to the ordinary HTTP path and be forwarded as a plain
    // GET — the upstream answers 404 and the browser only reports an opaque
    // "WebSocket connection failed". The one thing that strips those headers
    // in practice is an edge proxy that does not forward `Upgrade`/
    // `Connection` on this location (see docs/*/NGINX-DEPLOYMENT.md). Say so
    // once, loudly, instead of leaving the operator to guess.
    // Count every admitted request so teardown can wait for handlers that are
    // already past the gate (see close()); a login mid-scrypt must finish
    // before the session file changes owner.
    this.#inFlight += 1
    try {
      if (req.headers.upgrade === undefined && req.headers['sec-websocket-key'] !== undefined) {
        this.#warnMangledUpgrade()
        res.writeHead(426, { 'content-type': 'text/plain; charset=utf-8', connection: 'close' })
        res.end('websocket upgrade headers missing: the reverse proxy in front of this '
          + 'gateway did not forward Upgrade/Connection for this path\n')
        return
      }
      try {
        await this.#route(req, res)
      } catch (err) {
        this.onError?.(err)
        if (!res.headersSent) {
          // A classified OTP crypto error must never degrade into a bare
          // text/plain 500 — surface it as JSON so clients get an actionable code.
          if (err instanceof OTPCryptoError) {
            this.#json(res, err.status, { ok: false, error: err.code, message: err.message })
            return
          }
          res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' })
          res.end('internal error')
        } else {
          res.destroy()
        }
      }
    } finally {
      this.#inFlight -= 1
      if (this.#inFlight === 0 && this.#drainWaiters.length > 0) {
        const waiters = this.#drainWaiters
        this.#drainWaiters = []
        for (const done of waiters) done()
      }
    }
  }

  /** @param {http.IncomingMessage} req @param {http.ServerResponse} res */
  async #route(req, res) {
    const rawPathname = new URL(req.url ?? '/', 'http://x').pathname
    // Strip the basePath prefix so internal route matching stays
    // root-relative; a path outside it (e.g. '/dsh2/foo' with basePath
    // '/dsh') keeps its raw spelling.
    const pathname = this.#stripPathPrefix(rawPathname) ?? rawPathname

    for (const [method, pattern, handler] of this.#routes) {
      if (req.method !== method) continue
      const matched = pattern.endsWith('*')
        ? pathname.startsWith(pattern.slice(0, -1))
        : pathname === pattern
      if (matched) return handler(req, res)
    }

    // Everything else: the auth gate, then transparent forwarding.
    const token = tokenFromCookieHeader(req.headers.cookie, this.cookieName)
    if (!this.sessions.isValid(token)) {
      return this.#refuse(req, res, pathname, 'unauthenticated', '/login')
    }

    // Sessions logged in with the auto-generated initial password owe the
    // onboarding step (set a personal password): everything is blocked
    // except the onboarding flow itself.
    if (this.sessions.isNeedsOnboarding(token)) {
      return this.#refuse(req, res, pathname, 'onboarding-required', '/onboarding')
    }

    // Third gate: OTP is active but this session has not verified it yet.
    if (this.#otpActive() && !this.sessions.isOTPVerified(token)) {
      return this.#refuse(req, res, pathname, 'otp-required', '/otp/verify')
    }

    this.#forward(req, res)
  }

  /**
   * 302 to a gateway page; `location` is root-relative and rides the
   * basePath. Carries `no-store` like every other auth response: a cached
   * gate redirect bounces a signed-in user back to /login (or the reverse)
   * long after the session changed.
   */
  #redirect(res, location) {
    res.writeHead(302, { location: this.basePath + location, 'cache-control': 'no-store' })
    res.end()
  }

  /**
   * Refuse a request that failed a session gate: API/XHR requests answer 401
   * JSON (a redirect would be followed and hand the client an HTML login
   * page), page navigations answer a 302 to `location`.
   * @param {http.IncomingMessage} req - original request (header signals).
   * @param {string} pathname - basePath-stripped request path.
   * @param {string} error - machine code for the JSON answer.
   * @param {string} location - root-relative page to redirect to.
   */
  #refuse(req, res, pathname, error, location) {
    if (isApiRequest(req, pathname, this.apiPrefixes)) {
      // Through #json, not a bespoke writeHead: this payload describes
      // security state (unauthenticated / onboarding-required /
      // otp-required), so it must carry no-store like every other auth
      // answer — and the headers stay defined in exactly one place.
      this.#json(res, 401, { ok: false, error })
    } else {
      this.#redirect(res, location)
    }
  }

  /**
   * Gate a page that only makes sense behind a live session: answers the
   * /login redirect itself and returns false when the cookie names no live
   * session.
   */
  #requireSession(req, res) {
    if (this.sessions.isValid(tokenFromCookieHeader(req.headers.cookie, this.cookieName))) return true
    this.#redirect(res, '/login')
    return false
  }

  /**
   * Gateway page language: the dsh user preference wins, Accept-Language
   * fills in for fresh installs, zh is the fallback (see lib/locale.js).
   * Re-resolved on every render so a preference change applies without a
   * restart.
   */
  #pageLocale(req) {
    return pageLocale(this.localePreference(), req.headers['accept-language'])
  }

  /**
   * GET /onboarding — step 1 of the first-run flow: optional OTP binding.
   * Binding OTP revokes every session (the user lands back at /login and
   * re-enters onboarding with 2FA active), so step 1 only makes sense while
   * 2FA is NOT active yet — otherwise jump straight to the password step.
   */
  #serveOnboardingPage(req, res) {
    if (!this.#requireSession(req, res)) return
    if (this.#otpActive()) {
      this.#redirect(res, '/onboarding/password')
      return
    }
    sendHtml(res, onboardingPageHtml({
      locale: this.#pageLocale(req),
      basePath: this.basePath,
    }))
  }

  /** GET /onboarding/password — step 2: set the personal password (mandatory). */
  #serveOnboardingPasswordPage(req, res) {
    if (!this.#requireSession(req, res)) return
    sendHtml(res, onboardingPasswordPageHtml({
      locale: this.#pageLocale(req),
      basePath: this.basePath,
    }))
  }

  /** GET /login — render login or change-password page by state. */
  #serveLoginPage(req, res) {
    const token = tokenFromCookieHeader(req.headers.cookie, this.cookieName)
    const otpEnabled = this.#otpActive()
    // A session counts as "logged in" for the change-password page only when
    // it is fully verified; an unverified session (OTP active) sees the auth
    // form instead, since it cannot perform management actions yet.
    const verified = this.sessions.isValid(token) && !(otpEnabled && !this.sessions.isOTPVerified(token))
    const mode = verified ? 'change' : 'auth'
    sendHtml(res, loginPageHtml({
      mode, otpEnabled, digits: this.otp.otpDigits || 6,
      locale: this.#pageLocale(req),
      basePath: this.basePath,
    }))
  }

  /**
   * Seconds left on the shared per-address lockout, or 0 when the address is
   * not locked.
   *
   * Reads AND prunes exactly like every caller needs: an expired lock is
   * dropped, a live counter (`lockedUntil` 0) survives so it keeps counting
   * failures. Every password verification goes through this BEFORE scrypt: a
   * locked address must not be able to keep guessing just because the guess
   * happens to be correct.
   *
   * @param {string} key - client address (the same spelling as gateway-otp's addressOf).
   * @param {number} [now] - ms epoch.
   * @returns {number} retry-after seconds, 0 when not locked.
   */
  #lockedSeconds(key, now = Date.now()) {
    const entry = this.attempts.get(key)
    if (entry === undefined) return 0
    if (entry.lockedUntil > now) return retryAfterSeconds(entry.lockedUntil, now)
    if (entry.lockedUntil > 0) this.attempts.delete(key)
    return 0
  }

  /**
   * POST /login/auth — verify password, mint a session. Three rate layers:
   * 1. a GLOBAL per-minute attempt budget (defends against multi-IP
   *    hammering of the scrypt cost, which per-IP counters cannot);
   * 2. per-client-address lockout after `maxLoginFailures` for `lockMinutes`;
   * 3. async scrypt on the libuv pool, so a flood never blocks the event
   *    loop (the gateway keeps serving authenticated traffic).
   */
  async #handleAuth(req, res) {
    const now = Date.now()
    this.rateLimit.prune(now)
    const authIp = this.sourceIp(req)
    if (!this.rateLimit.globalAuthAllowed(now)) {
      this.#authEvent('login-failed', authIp, 'rate-limited')
      return this.#json(res, 429, { ok: false, error: 'rate-limited' })
    }
    const body = await this.#readJson(req, res)
    if (body === undefined) return
    const { password, otp, backupCode } = body
    // The maps are shared with gateway-otp, whose addressOf(req) must spell
    // this key identically or lockout and OTP-window counts would split.
    const key = authIp

    const lockedFor = this.#lockedSeconds(key, now)
    if (lockedFor > 0) {
      // Locked: refuse even the correct password until the window passes.
      this.#authEvent('login-failed', authIp, 'too-many-attempts')
      return this.#json(res, 429, { ok: false, error: 'too-many-attempts', retryAfterSeconds: lockedFor })
    }

    if (typeof password !== 'string' || !await verifyPassword(password)) {
      // One uniform 401: never reveal whether a password exists or which part failed.
      this.rateLimit.recordFailure(key, now)
      const entry = this.attempts.get(key)
      if (entry.lockedUntil > now) {
        // Security event is emitted by the rate limiter (once per lockout).
        this.#authEvent('login-failed', authIp, 'too-many-attempts')
        return this.#json(res, 429, {
          ok: false, error: 'too-many-attempts',
          retryAfterSeconds: retryAfterSeconds(entry.lockedUntil, now),
        })
      }
      this.#authEvent('login-failed', authIp, 'invalid-credentials')
      return this.#json(res, 401, { ok: false, error: 'invalid-credentials' })
    }
    this.attempts.delete(key) // success clears the failure counter

    // 2FA is required at login whenever a binding is active.
    const otpEnabled = this.#otpActive()

    if (otpEnabled) {
      // 2FA gate at login: a TOTP code OR a single-use backup code. The
      // backup path is what makes a lost authenticator recoverable — the
      // only other backup entry (/otp/verify) requires an existing session,
      // which a locked-out user can never obtain.
      const hasOtp = typeof otp === 'string' && otp.length === (this.otp.otpDigits || 6)
      const hasBackup = typeof backupCode === 'string' && backupCode.length > 0
      if (!hasOtp && !hasBackup) {
        this.#authEvent('login-failed', authIp, 'otp-required')
        return this.#json(res, 400, { ok: false, error: 'otp-required' })
      }
      // A correct password with a wrong code never hits the lockout counter
      // above, so cap code guesses per address with the OTP budget too.
      if (!this.rateLimit.otpVerifyAllowed(key, now)) {
        this.#authEvent('login-failed', authIp, 'rate-limited')
        return this.#json(res, 429, { ok: false, error: 'rate-limited' })
      }

      if (hasBackup) {
        const valid = await verifyAndUseBackupCode(backupCode)
        if (!valid) {
          this.rateLimit.recordFailure(key, now)
          this.#authEvent('login-failed', authIp, 'invalid-backup-code')
          return this.#json(res, 401, { ok: false, error: 'invalid-credentials' })
        }
      } else {
        let secret
        try {
          secret = getOTPSecret()
        } catch (err) {
          if (err instanceof OTPCryptoError) {
            this.#authEvent('login-failed', authIp, err.code)
            return this.#json(res, err.status, { ok: false, error: err.code, message: err.message })
          }
          throw err
        }
        if (!secret) {
          this.#authEvent('login-failed', authIp, 'otp-secret-missing')
          return this.#json(res, 500, { ok: false, error: 'otp-secret-missing' })
        }
        if (!this.#verifyOtp(secret, otp, key)) {
          this.#authEvent('login-failed', authIp, 'invalid-otp')
          return this.#json(res, 401, { ok: false, error: 'invalid-credentials' })
        }
      }

      // Both password and 2FA verified - issue session as fully verified.
      // Nothing after issue() may await: a concurrent cookie-name change
      // would otherwise revoke this token (and switch the cookie name) before
      // the reply, producing a 200 with an already-dead session cookie. The
      // liveness guard keeps the reply honest even if a synchronous hook
      // revokes the token in the same turn.
      const token = this.sessions.issue(credentialBinding(this.cookieName, this.cookieNameGeneration))
      this.sessions.markOTPVerified(token)
      const initial = isInitialPassword()
      if (!this.sessions.isValid(token)) {
        this.#authEvent('login-failed', authIp, 'session-revoked')
        return this.#json(res, 409, { ok: false, error: 'login-interrupted' })
      }
      if (initial && !this.sessions.markNeedsOnboarding(token)) {
        this.#warnOnboardingNotDurable()
      }
      this.#authEvent('login-success', authIp, 'otp')
      return this.#json(res, 200, { ok: true }, sessionCookie(token, this.#secureCookieOrWarn(req), this.cookieName))
    }

    // Same rule as the OTP branch: issue, guard and reply run in one turn.
    const token = this.sessions.issue(credentialBinding(this.cookieName, this.cookieNameGeneration))
    // A session logged in with the auto-generated initial password must
    // complete onboarding before anything else.
    const initial = isInitialPassword()
    if (!this.sessions.isValid(token)) {
      this.#authEvent('login-failed', authIp, 'session-revoked')
      return this.#json(res, 409, { ok: false, error: 'login-interrupted' })
    }
    if (initial && !this.sessions.markNeedsOnboarding(token)) {
      this.#warnOnboardingNotDurable()
    }
    this.#authEvent('login-success', authIp, 'password')
    this.#json(res, 200, { ok: true }, sessionCookie(token, this.#secureCookieOrWarn(req), this.cookieName))
  }

  /**
   * Whether 2FA is active: a stored secret exists and the record says
   * enabled.
   */
  #otpActive() {
    // 2FA is active once the user has bound and verified an authenticator —
    // enabling it is a user action (settings panel / onboarding), no
    // deployment switch is required.
    return hasOTP() && getOTPStatus().enabled
  }

  /**
   * Verify a TOTP code against the persisted secret with replay protection:
   * failures count into the per-address lockout, success advances the
   * lastCounter watermark.
   * @returns {boolean} whether the code is valid and not replayed.
   */
  #verifyOtp(secret, otp, address) {
    const period = this.otp.otpPeriod || 30
    const result = verifyTOTP(secret, otp, {
      // `?? 1`, never `|| 1`: the config allows a zero-width window (0 = no
      // tolerance) and `||` would silently coerce it to 1.
      window: this.otp.otpWindow ?? 1,
      digits: this.otp.otpDigits || 6,
      period,
      lastCounter: getLastCounter(),
    })
    if (!result.valid) {
      this.rateLimit.recordFailure(address, Date.now())
      return false
    }
    // Clamp the replay watermark to the current time step. A code from a
    // *future* step (clock skew, or just inside the acceptance window) is still
    // accepted for login, but we must NOT advance `lastCounter` past "now":
    // doing so would permanently reject the genuinely-current and next steps as
    // replays until wall-clock time catches up, locking the user out of TOTP.
    const currentStep = Math.floor(Date.now() / 1000 / period)
    setLastCounter(Math.min(result.counter, currentStep))
    return true
  }

  /**
   * Resolve the session token for a request that requires a FULLY
   * authenticated session — password AND, when 2FA is active, completed OTP
   * verification. Unverified sessions (OTP became active after their login)
   * may only use the OTP verification endpoints themselves (/otp/verify,
   * /otp/verify-backup and the verify page); everything that reads or mutates
   * security state (settings, OTP management, password change) is gated here,
   * so a half-authenticated session cannot modify config or take over an
   * account.
   * @returns {string|undefined} the token when allowed; otherwise responds 401 and returns undefined.
   */
  #verifiedTokenOr401(req, res) {
    const token = tokenFromCookieHeader(req.headers.cookie, this.cookieName)
    if (!this.sessions.isValid(token)) {
      this.#json(res, 401, { ok: false, error: 'unauthenticated' })
      return undefined
    }
    if (this.#otpActive() && !this.sessions.isOTPVerified(token)) {
      this.#json(res, 401, { ok: false, error: 'otp-required' })
      return undefined
    }
    return token
  }

  /** POST /login/change — verify old password, set new one, revoke every session. */
  async #handleChange(req, res) {
    const token = this.#verifiedTokenOr401(req, res)
    if (token === undefined) return
    const changeIp = this.sourceIp(req)
    if (!this.rateLimit.globalAuthAllowed(Date.now())) {
      this.#authEvent('password-change-failed', changeIp, 'rate-limited')
      return this.#json(res, 429, { ok: false, error: 'rate-limited' })
    }
    const body = await this.#readJson(req, res)
    if (body === undefined) return
    const { oldPassword, newPassword } = body
    if (typeof oldPassword !== 'string' || typeof newPassword !== 'string'
      || newPassword.length === 0) {
      this.#authEvent('password-change-failed', changeIp, 'bad-payload')
      return this.#json(res, 400, { ok: false, error: 'bad-payload' })
    }
    // Shared lockout, read BEFORE scrypt: a locked address must not be able to
    // re-authenticate (and change the password) just because the guess is
    // right. Same rule as /login/auth.
    const lockedFor = this.#lockedSeconds(changeIp)
    if (lockedFor > 0) {
      this.#authEvent('password-change-failed', changeIp, 'too-many-attempts')
      return this.#json(res, 429, { ok: false, error: 'too-many-attempts', retryAfterSeconds: lockedFor })
    }
    if (!await verifyPassword(oldPassword)) {
      // Wrong old password counts toward the same per-address lockout as
      // login failures: a held session must not enable unlimited guessing.
      // Same key spelling as gateway-otp's addressOf(req): one address, one
      // shared lockout counter across endpoints.
      const key = changeIp
      this.rateLimit.recordFailure(key, Date.now())
      const entry = this.attempts.get(key)
      if (entry.lockedUntil > Date.now()) {
        this.#authEvent('password-change-failed', changeIp, 'too-many-attempts')
        return this.#json(res, 429, {
          ok: false, error: 'too-many-attempts',
          retryAfterSeconds: retryAfterSeconds(entry.lockedUntil, Date.now()),
        })
      }
      this.#authEvent('password-change-failed', changeIp, 'invalid-password')
      return this.#json(res, 401, { ok: false, error: 'invalid-password' })
    }
    const strength = validatePasswordStrength(newPassword, this.policy)
    if (!strength.ok) {
      this.#authEvent('password-change-failed', changeIp, strength.reason)
      return this.#json(res, 400, { ok: false, error: strength.reason })
    }
    await setPassword(newPassword)
    // The persisted table is bound to the password fingerprint, so a file that
    // failed to update here is discarded on the next boot anyway — the
    // revocation is durable through that binding, not through this return
    // value. Warn, but never fail a password change over a disk error.
    if (!this.sessions.revokeAll()) {
      this.onError?.(new Error(
        'dsh-auth-gateway: 会话文件未能更新（密码已变更）。旧票据不会复活：'
        + '会话文件绑定了密码指纹，下次启动会整表丢弃。',
      ))
    }
    this.#authEvent('password-change', changeIp)
    // All sessions die, including the caller's — the client shows a re-login prompt.
    this.#json(res, 200, { ok: true }, expiredCookie(this.#secureCookie(req), this.cookieName))
  }

  /** POST /login/logout — drop the caller's session. */
  #handleLogout(req, res) {
    const token = tokenFromCookieHeader(req.headers.cookie, this.cookieName)
    const valid = this.sessions.isValid(token)
    if (valid) {
      const ip = this.sourceIp(req)
      const durable = this.sessions.revoke(token)
      // Fail closed: when the revocation could not be made durable the ticket
      // may still sit on disk and would come back on the next boot, so this is
      // NOT reported as a clean logout. The cookie is cleared either way —
      // this browser is out — and the panel shows the failure.
      if (!durable) {
        this.#authEvent('logout', ip, 'persist-failed')
        return this.#json(res, 500, { ok: false, error: 'session-revoke-failed' }, expiredCookie(this.#secureCookie(req), this.cookieName))
      }
      this.#authEvent('logout', ip)
    }
    this.#json(res, 200, { ok: true }, expiredCookie(this.#secureCookie(req), this.cookieName))
  }

  /**
   * Warn when the onboarding flag could not be made durable.
   *
   * The live session is already gated in memory, so the login itself is fine;
   * the risk is a stale on-disk copy that would restore this session WITHOUT
   * the flag after a restart, keeping the one-time initial password valid.
   * (In the normal first-run state persistence is off entirely, so this only
   * fires when someone enabled it and the disk then failed.)
   */
  #warnOnboardingNotDurable() {
    this.onError?.(new Error(
      'dsh-auth-gateway: 引导标记未能持久化，且会话文件作废失败——重启后该会话可能被恢复为“已完成引导”。'
      + '请删除 $DSH_HOME/auth-gateway/sessions.json 后重试。',
    ))
  }

  /**
   * Apply the startup decision to the session table.
   *
   * Called by the plugin entry AFTER `onError` / `onAuthEvent` are wired and
   * BEFORE the listener starts, so a discarded table is both warned about and
   * audited instead of vanishing silently (the constructor cannot do this: the
   * sinks are assigned after it returns).
   *
   * OFF is a durable statement too: a sessions.json left by an earlier ON
   * state — or by a delete that failed — is deleted here. Otherwise a later
   * ON start could restore tickets the operator believed were gone.
   *
   * A load failure degrades to an empty table — the login page must stay
   * reachable — but it is never silent.
   */
  restorePersistedSessions() {
    if (this.#slot !== null) return
    this.#slot = {}
    const carried = carriedSessionTables.get(this.#home)?.handoff
    carriedSessionTables.set(this.#home, this.#slot)
    clearTimeout(carried?.timer)
    const adopt = carried && carried.expires > Date.now() && carried.key === this.#carryKey()
      && this.#home === resolve(dshHome())
      && sameBinding(carried.binding, credentialBinding(this.cookieName, this.cookieNameGeneration))
    if (adopt) {
      this.sessions.loadCarried(carried.rows, carried.binding)
      this.#authEvent('session-carry-restore', 'local', String(this.sessions.sessions.size))
    }
    if (this.panelApi.sessionPersistenceEnabled()) {
      if (adopt) {
        if (!this.applySessionPersistence(true)) this.sessionPersistence.discard('交接的会话表未能持久化')
      } else {
        this.sessions.enablePersistence({ restore: true })
        this.#authEvent('session-persistence-restore', 'local', String(this.sessions.sessions.size))
      }
      return
    }
    if (!this.sessions.dropPersistedTable()) {
      // The store already reported the delete failure through onPersistError;
      // this line pins the reason so the audit trail says what was attempted.
      this.#authEvent('session-persist-failed', 'local', 'off-cleanup')
    }
  }

  /**
   * Build the persistence half for the session table.   *
   * `canPersist` keeps the whole table off disk while the one-time initial
   * password is still in use: an onboarding session must never be restorable,
   * because that would let the initial credential stay valid forever.
   * @returns {ReturnType<typeof createSessionPersistence>}
   */
  #newSessionPersistence() {
    return createSessionPersistence({
      onError: (err, op) => {
        // Load-time degradation and file invalidation happen INSIDE the half
        // (writes are reported by SessionStore with their own op), so this is
        // the only place that can put them in the audit trail. A table that
        // was silently dropped at boot is exactly what an operator must see;
        // `op` says which step failed (a failed `discard` means the tickets
        // could NOT be invalidated, which is the case that must not read as a
        // mere load problem).
        this.#authEvent('session-persist-failed', 'local', op ?? 'load')
        this.onError?.(err)
      },
      // Nothing may be persisted while there is no password record at all, or
      // while the one-time initial password is still in use:
      //   - no password.json means `dsh-auth-gateway-reset` just ran. A
      //     long-lived process still holds the pre-reset sessions in memory;
      //     without this gate the next table write would record them with the
      //     "no password" binding and the next boot would restore them — a
      //     reset must invalidate every ticket, not just future ones;
      //   - an initial-password session must never be restorable, or that
      //     one-time credential would stay valid forever.
      canPersist: () => hasPassword() && !isInitialPassword(),
      // Bind persisted tickets to the effective cookie name AND its monotonic
      // generation. A crash after the panel saves a new name but before
      // revokeAll finishes cannot resurrect old tickets under the new name,
      // and a later reset back to the old name cannot match an older table.
      // Legacy files have no cookie binding: accept them only while the
      // deployment config still names the cookie and generation is zero,
      // preserving sessions across a plugin upgrade without weakening a
      // panel rename or a subsequent reset.
      cookieName: () => this.cookieName,
      cookieGeneration: () => this.cookieNameGeneration,
      allowLegacyBinding: () => this.cookieName === this.deploymentCookieName
        && this.cookieNameGeneration === 0,
    })
  }

  /**
   * Apply the effective persistence decision to the live session table.
   *
   * Enabling writes the CURRENT in-memory sessions (never the file — a stale
   * file must not resurrect tickets already revoked in this process), so the
   * operator stays signed in. Disabling deletes the file: turning the feature
   * off has to leave no tickets behind.
   *
   * @param {boolean} enabled
   * @returns {boolean} whether the on-disk state now matches the decision
   *   (table written / file gone). A false here is a degraded state, not a
   *   failed request: the sessions stay valid in memory either way.
   */
  applySessionPersistence(enabled) {
    if (!enabled) return this.sessions.disablePersistence()
    if (!this.sessions.enablePersistence()) return false
    return this.sessions.persistNow()
  }

  // ── helpers ───────────────────────────────────────────────────────────

  /** Read and parse a bounded JSON body; responds 400 and returns undefined on failure. */
  #readJson(req, res) {
    return new Promise((resolve) => {
      const chunks = []
      let size = 0
      let done = false
      req.on('data', (chunk) => {
        if (done) return
        size += chunk.length
        if (size > MAX_BODY_BYTES) {
          done = true
          this.#json(res, 413, { ok: false, error: 'payload-too-large' })
          req.destroy()
          resolve(undefined)
          return
        }
        chunks.push(chunk)
      })
      req.on('end', () => {
        if (done) return
        done = true
        let parsed
        try {
          parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        } catch {
          this.#json(res, 400, { ok: false, error: 'invalid-json' })
          resolve(undefined)
          return
        }
        resolve(parsed)
      })
      req.on('error', () => {
        if (!done) {
          done = true
          this.#json(res, 400, { ok: false, error: 'bad-request' })
          resolve(undefined)
        }
      })
    })
  }

  /** JSON response with an optional Set-Cookie header (string or array).
   *  Auth responses carry no-store: the payloads describe security state
   *  (OTP status, cookie policy) and must never be served from a shared cache.
   *  @param {string|string[]} [setCookie]
   */
  #json(res, status, payload, setCookie) {
    const headers = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
    if (setCookie !== undefined) headers['set-cookie'] = setCookie
    res.writeHead(status, headers)
    res.end(JSON.stringify(payload))
  }

  /**
   * Whether THIS response's session cookie gets the Secure attribute:
   * pinned true/false by the effective policy (panel override or the
   * composition value — see gateway-panel-api.js), else auto-followed from
   * the request's transport. The decision itself lives in auth.js
   * (secureForPolicy), shared with the panel's post-save cookie reissue.
   */
  #secureCookie(req, mode = this.panelApi.cookieSecureMode()) {
    return secureForPolicy(mode, req)
  }

  /**
   * Like #secureCookie, but warns through the config-warning sink when a
   * FORCED policy is about to be voided: on a plain-HTTP link the browser
   * refuses to store the Secure cookie, so a login that just succeeded
   * cannot actually hold a session — the most confusing failure of this
   * feature, and on a headless LAN box the panel card that explains it is
   * unlikely to be open. The warning fires at the session-minting call
   * sites only (clearing cookies need no such signal). The plugin wires
   * this sink to a console warning, because ctx.logger alone stays in the
   * in-memory buffer (see index.js).
   * @returns {boolean} the Secure decision, as #secureCookie would give it.
   */
  #secureCookieOrWarn(req) {
    const mode = this.panelApi.cookieSecureMode()
    const secure = this.#secureCookie(req, mode)
    // The warning keys off the LINK, not the decision: forced mode always
    // answers secure=true (that is exactly why plain-HTTP browsers refuse
    // the cookie and the login cannot hold a session).
    if (mode === true && !requestIsSecure(req)) {
      this.onConfigWarning?.(new Error(
        'dsh-auth-gateway: cookieSecure 已强制开启（true），但当前连接不是 TLS——'
        + '浏览器将拒绝保存 Secure Cookie，刚完成的登录不会生效。'
        + '请为网关前置 TLS（反向代理需透传 X-Forwarded-Proto: https），或把 cookieSecure 改回 auto。',
      ))
    }
    return secure
  }

  /**
   * Emit an auth-audit event to the plugin sink. Never carries credentials,
   * tokens or secrets — only the event kind, client address and a reason
   * code. The plugin maps this onto its logger.
   */
  #authEvent(kind, ip, reason) {
    if (typeof this.onAuthEvent !== 'function') return
    const payload = { kind, ip }
    if (reason !== undefined) payload.reason = reason
    this.onAuthEvent(payload)
  }

  // ── forwarding ────────────────────────────────────────────────────────

  /**
   * Strip basePath prefix from a raw URL for upstream forwarding.
   * When basePath is '/dsh' and req.url is '/dsh/assets/foo.js',
   * returns '/assets/foo.js'. For root basePath, returns as-is.
   */
  #stripBasePath(rawUrl) {
    if (this.basePath === '') return rawUrl
    try {
      const url = new URL(rawUrl ?? '/', 'http://internal')
      const stripped = this.#stripPathPrefix(url.pathname)
      if (stripped === null) return rawUrl
      return stripped + url.search
    } catch {
      return rawUrl // unparsable target: forward it verbatim
    }
  }

  /**
   * Strip the basePath prefix from a root-relative pathname, boundary-checked
   * so '/dsh2/foo' is NOT treated as basePath '/dsh' + '/2/foo'. Returns the
   * remainder ('/' when the path is exactly the basePath), or null when the
   * path lies outside the basePath.
   * @param {string} pathname
   * @returns {string|null}
   */
  #stripPathPrefix(pathname) {
    if (this.basePath === '') return pathname
    if (!pathname.startsWith(this.basePath)) return null
    const rest = pathname.slice(this.basePath.length)
    if (rest !== '' && !rest.startsWith('/')) return null
    return rest || '/'
  }

  /**
   * Transparent HTTP forward: strip the basePath prefix, normalize the
   * request-target to origin form, then hand off to the forwarder (which
   * rewrites Host/Origin to the loopback upstream — see lib/forward.js for
   * the security rationale).
   * @param {http.IncomingMessage} req
   * @param {http.ServerResponse} res
   * @param {object} [opts]
   * @param {boolean} [opts.upstreamAuth=true] - gate-passed forwards carry
   *   the minted upstream browser-auth cookie; pass false on the pre-gate
   *   public-asset branch so an anonymous request never transports the
   *   fully-privileged bearer (defense in depth, see lib/forward.js).
   * @param {boolean} [opts.preserveLoopbackHost=false] - keep a loopback
   *   browser Host (publicPaths handshakes only, see lib/forward.js).
   */
  #forward(req, res, { upstreamAuth = true, preserveLoopbackHost = false } = {}) {
    const forwardPath = normalizeForwardPath(this.#stripBasePath(req.url))
    if (forwardPath === null) {
      res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('bad request')
      return
    }
    this.forwarder.forward(req, res, forwardPath, { upstreamAuth, preserveLoopbackHost })
  }

  /**
   * WebSocket upgrade forward. Unauthenticated upgrades are rejected
   * outright — the event stream never starts. The transport plumbing lives
   * in the forwarder; this method owns only the gates.
   */
  #handleUpgrade(req, socket, head) {
    const token = tokenFromCookieHeader(req.headers.cookie, this.cookieName)
    if (!this.sessions.isValid(token)) {
      socket.destroy()
      return
    }
    // Same gate as #route: a session that owes onboarding must not reach the
    // upstream event stream either — "nothing usable before a personal
    // password is set" applies to WebSocket data just as it does to HTTP.
    if (this.sessions.isNeedsOnboarding(token)) {
      socket.destroy()
      return
    }
    // WebSocket upgrades must satisfy the same OTP gate as forwarded HTTP:
    // an unverified session must not reach the upstream event stream.
    const otpActive = this.#otpActive()
    if (otpActive && !this.sessions.isOTPVerified(token)) {
      socket.destroy()
      return
    }
    const forwardPath = normalizeForwardPath(this.#stripBasePath(req.url))
    if (forwardPath === null) {
      socket.destroy()
      return
    }
    this.forwarder.upgrade(req, socket, head, forwardPath)
  }
}

/**
 * Whether a (basePath-stripped) pathname is inside dsh's /api namespace —
 * answered 401 instead of redirected. Boundary-checked: '/api' and '/api/…'
 * qualify; lookalikes such as '/apiff' fall back to request classification.
 */
function isApiPath(pathname) {
  return pathname === '/api' || pathname.startsWith('/api/')
}

/**
 * Whether an unauthenticated request expects a machine-readable refusal
 * (401 JSON) rather than an HTML login redirect. Only browser page
 * navigations should follow a 302 into /login: XHR/fetch clients would follow
 * it too, receive a 200 login page, and keep polling. For paths not declared
 * as API, the browser fetch mode takes precedence over legacy client hints.
 * A request with none of these hints keeps the historical 302 behaviour.
 * @param {http.IncomingMessage} req
 * @param {string} pathname - basePath-stripped request path.
 * @param {string[]} apiPrefixes - normalized configured prefixes.
 */
function isApiRequest(req, pathname, apiPrefixes) {
  if (isApiPath(pathname)) return true
  if (apiPrefixes.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`))) return true
  const headers = req.headers
  const mode = headers['sec-fetch-mode']
  if (typeof mode === 'string' && mode !== '') return mode !== 'navigate'
  const requestedWith = headers['x-requested-with']
  if (typeof requestedWith === 'string' && requestedWith.trim().toLowerCase() === 'xmlhttprequest') return true
  const dest = headers['sec-fetch-dest']
  if (typeof dest === 'string' && dest !== '') {
    return !['document', 'iframe', 'frame', 'embed', 'object'].includes(dest)
  }
  const accept = headers.accept
  if (typeof accept === 'string' && accept !== '') return !explicitlyAcceptsHtml(accept)
  return false
}

/** @param {string} accept */
function explicitlyAcceptsHtml(accept) {
  const ranges = accept.replace(/"(?:\\.|[^"\\])*"/g, '""').split(',')
  return ranges.some((range) => {
    const [type, ...parameters] = range.toLowerCase().split(';').map((part) => part.trim())
    if (type !== 'text/html') return false
    const weight = parameters.find((part) => /^q\s*(?:=|$)/.test(part))
    if (weight === undefined) return true
    const match = /^q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.exec(weight)
    return match !== null && Number(match[1]) > 0
  })
}

/**
 * Create a gateway from plugin config with defaults; validates the numbers.
 * @param {object} [config] - resolved plugin config.
 * @param {object} [runtime] - non-config runtime wiring from the plugin
 *   entry (kept out of config, which is user-facing schema-validated).
 * @param {() => (Buffer | undefined)} [runtime.upstreamSecretReader] - sync
 *   source of the upstream browser-auth signing secret (dsh <= 0.2.2).
 * @param {{ attach: (headers: Record<string, unknown>) => void }} [runtime.upstreamCredential] -
 *   provider-mode upstream credential (dsh >= 0.2.3).
 * @param {{version: string, repository: string}} [runtime.versionInfo] -
 *   running plugin identity (lib/version.js).
 * @param {object} [runtime.updateChecker] - new-version checker
 *   (lib/update-check.js); absent → no outbound request is ever made.
 * @param {boolean} [runtime.updateCheckAuto] - allow the automatic check
 *   (the `updateCheck` config; the panel's manual button works regardless).
 * @param {() => ('zh'|'en'|undefined)} [runtime.localePreference] - current
 *   dsh UI language (lib/locale.js), forwarded to the gateway.
 * @param {import('./session-store.js').CookieNameOverride|null} [runtime.cookieNameOverride] -
 *   panel-owned session-cookie name and epoch read from the credential record
 *   before listening.
 * @param {{read: () => Promise<import('./session-store.js').CookieNameOverride|null>,
 *   write: (state: import('./session-store.js').CookieNameOverride) => Promise<void>}} [runtime.cookieNameOverrideStore] -
 *   persistence half of that override, forwarded to the gateway.
 * @param {'auto'|true|false|null} [runtime.cookieSecureOverride] - panel-owned
 *   Secure policy read from the credential record before listening.
 * @param {{read: () => Promise<'auto'|true|false|null>,
 *   write: (mode: 'auto'|true|false) => Promise<void>,
 *   clear: () => Promise<void>}} [runtime.cookieSecureOverrideStore] -
 *   persistence half of that override, forwarded to the gateway.
 * @param {boolean|null} [runtime.sessionPersistenceOverride] - panel-owned
 *   session-persistence decision read from the credential record before
 *   listening (null = none; the deployment config rules).
 * @param {{read: () => Promise<boolean|null>,
 *   write: (enabled: boolean) => Promise<void>}} [runtime.sessionPersistenceStore] -
 *   persistence half of that override, forwarded to the gateway.
 * @param {string[]|null} [runtime.trustedProxiesOverride] - panel-owned
 *   trusted-proxy rule list read from the credential record before listening
 *   (null = none; the deployment config `trustedProxies` rules).
 * @param {{read: () => Promise<string[]|null>, write: (rules: string[]) => Promise<void>,
 *   clear: () => Promise<void>}} [runtime.trustedProxiesOverrideStore] -
 *   persistence half of that override, forwarded to the gateway.
 */
export function createGateway(config, { upstreamSecretReader, upstreamCredential, localePreference, versionInfo, updateChecker, updateCheckAuto, cookieNameOverride, cookieNameOverrideStore, cookieSecureOverride, cookieSecureOverrideStore, sessionPersistenceOverride, sessionPersistenceStore, trustedProxiesOverride, trustedProxiesOverrideStore } = {}) {
  const listenHost = config?.listenHost ?? '0.0.0.0'
  const listenPort = config?.listenPort ?? 3080
  const upstreamHost = config?.upstreamHost ?? '127.0.0.1'
  const upstreamPort = config?.upstreamPort ?? 3081
  const basePath = config?.basePath ?? '/'
  const cookieName = config?.cookieName ?? 'dsh_auth'
  for (const [name, value] of [['listenPort', listenPort], ['upstreamPort', upstreamPort]]) {
    if (!Number.isInteger(value) || value < 1 || value > 65535) {
      throw new Error(`dsh-auth-gateway: ${name} must be an integer port (got ${JSON.stringify(value)})`)
    }
  }
  const policy = {
    minPasswordLength: config?.minPasswordLength ?? 8,
    requireMixedCase: config?.requireMixedCase ?? true,
    requireSpecial: config?.requireSpecial ?? true,
    maxLoginFailures: config?.maxLoginFailures ?? 5,
    lockMinutes: config?.lockMinutes ?? 5,
    maxGlobalAuthAttemptsPerMinute: config?.maxGlobalAuthAttemptsPerMinute ?? 60,
    maxOtpAttemptsPerMinute: config?.maxOtpAttemptsPerMinute ?? 10,
  }
  const otp = {
    otpIssuer: config?.otpIssuer ?? 'dsh-auth-gateway',
    otpPeriod: config?.otpPeriod ?? 30,
    otpDigits: config?.otpDigits ?? 6,
    otpWindow: config?.otpWindow ?? 1,
    backupCodeCount: config?.backupCodeCount ?? 10,
    backupCodeLength: config?.backupCodeLength ?? 8,
  }
  // A direct caller may hand over the same comma-separated string the schema
  // accepts; normalizing it here keeps ONE meaning for the field instead of
  // silently dropping the exemption on an Array.isArray check. (The plugin
  // itself always arrives with a schema-validated array.)
  const publicPaths = typeof config?.publicPaths === 'string'
    ? config.publicPaths.split(',').map((entry) => entry.trim()).filter((entry) => entry !== '')
    : config?.publicPaths ?? ['/oauth/callback']
  const apiPrefixes = config?.apiPrefixes
  const trustedProxies = config?.trustedProxies
  const trustedProxyHeader = config?.trustedProxyHeader
  return new LoginGateway({ listenHost, listenPort, upstreamHost, upstreamPort, basePath, cookieName, cookieNameOverride, cookieNameOverrideStore, policy, otp, cookieSecure: config?.cookieSecure ?? 'auto', publicPaths, apiPrefixes, trustedProxies, trustedProxiesOverride, trustedProxiesOverrideStore, trustedProxyHeader, cookieSecureOverride, cookieSecureOverrideStore, sessionPersistence: config?.sessionPersistence === true, sessionPersistenceOverride, sessionPersistenceStore, upstreamSecretReader, upstreamCredential, localePreference, versionInfo, updateChecker, updateCheckAuto })
}
