/**
 * In-memory session tokens and cookie handling.
 *
 * Session model: a random 256-bit token per login, kept in process
 * memory with an expiry. By default a dsh restart logs everyone out — the
 * documented behaviour (see docs/zh/SECURITY.md「已知限制」). The optional
 * persistence half (lib/session-store.js, OFF unless the operator enables it)
 * lets the table survive a restart; see {@link SessionStore#enablePersistence}
 * for what is and is not written, and why a revocation must never be
 * best-effort. Password changes revoke the whole table.
 *
 * The Secure attribute is decided per response by the caller (the
 * `cookieSecure` config: 'auto' follows {@link requestIsSecure}, true/false
 * pin it) — see docs/zh/SECURITY.md「明文 HTTP」for the deployment trade-off.
 */

import { randomBytes } from 'node:crypto'

export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60 // 30 days
const COOKIE_NAME = 'dsh_auth'

/** RFC 6265 token chars: what a cookie name may contain. */
const COOKIE_NAME_PATTERN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/

/**
 * Reject reserved cookie prefixes regardless of case: all require Secure,
 * which the gateway does not always set. Keep ordinary names case-sensitive.
 * Shared by the Config validator and the gateway constructor so the two
 * never disagree.
 *
 * @param {unknown} name
 * @returns {boolean}
 */
export function isValidCookieName(name) {
  return typeof name === 'string'
    && name.length <= 128
    && COOKIE_NAME_PATTERN.test(name)
    && !/^__(?:host|secure|http)-/i.test(name)
}

/** One live session. */
export class Session {
  constructor(expiresAt) {
    this.expiresAt = expiresAt
    /** Temporary OTP secret during setup (not yet verified). */
    this.tempOTP = null
    /** Whether OTP verification has been completed for this session. */
    this.otpVerified = false
    /** Whether this session logged in with the auto-generated initial
     * password and still owes the onboarding step (set a new password). */
    this.needsOnboarding = false
  }
}

/**
 * Session table owned by one gateway instance.
 *
 * Persistence is opt-in: the store never touches the filesystem itself, it
 * only drives the persistence half it was given (lib/session-store.js). The
 * ON/OFF state also lives here, so every durable rule is decided in one place:
 *
 *   - `issue()` and the OTP flag mutation persist BEST-EFFORT while the
 *     feature is ON. A failed write leaves the session in memory only, which
 *     is exactly the pre-persistence behaviour — never a login that fails
 *     because a disk hiccupped.
 *   - `revoke()` / `revokeAll()` persist STRICTLY. A logout that could not be
 *     recorded must not be reported as a success: the ticket may still be on
 *     disk and would come back on the next boot.
 *   - Turning the feature OFF (`disablePersistence`) ALWAYS attempts the
 *     on-disk delete, even when it is already detached — a retry must never
 *     short-circuit into "durable" while the file is still there.
 *   - `freeze()` retires the instance: once the gateway's listener closed, a
 *     late handler must not write the session file the next instance owns.
 */
export class SessionStore {
  /**
   * @param {object} [options]
   * @param {object} [options.persistence] - persistence half from
   *   lib/session-store.js (`load` / `save` / `clear` / `discard`). Absent →
   *   the table is memory-only, the historical behaviour.
   * @param {boolean} [options.persistenceEnabled] - whether writes go through
   *   right now; defaults to "yes when a half was provided", so an embedder
   *   that hands over a half keeps the historical write-through behaviour.
   * @param {(err: Error, op: string) => void} [options.onPersistError] - sink
   *   for persistence failures; the gateway turns it into a console warning
   *   plus an audit event.
   */
  constructor({ persistence = null, persistenceEnabled = persistence !== null, onPersistError } = {}) {
    /** @type {Map<string, Session>} */
    this.sessions = new Map()
    this.#storage = persistence
    this.#persistEnabled = persistence !== null && persistenceEnabled === true
    this.#onPersistError = typeof onPersistError === 'function' ? onPersistError : null
  }

  /** File half; may be present while the feature is OFF so it can be cleaned. */
  #storage = null

  /** Credential state under which the current rows were issued or restored. */
  #binding

  get binding() {
    return this.#binding
  }

  /** Whether writes and restores currently go through the persistence half. */
  #persistEnabled = false

  /** Set by {@link freeze}: a retired instance performs no disk effects. */
  #frozen = false

  /** Failure sink for persistence problems. */
  #onPersistError = null

  /** Whether writes are currently going to disk. */
  get persistenceEnabled() {
    return this.#persistEnabled
  }

  /** Report a persistence failure without ever throwing into the auth path. */
  #report(err, op) {
    if (this.#onPersistError === null) return
    try {
      this.#onPersistError(err instanceof Error ? err : new Error(String(err)), op)
    } catch {
      // A broken sink must not break a login either.
    }
  }

  /**
   * The rows worth writing: live, fully-onboarded sessions only.
   *
   * Two exclusions, both deliberate:
   *   - expired rows (they would be dropped on load anyway);
   *   - sessions that still owe onboarding. An onboarding session is a
   *     first-run artefact whose whole point is that the one-time initial
   *     password gets replaced; restoring one after a restart would let that
   *     credential stay valid forever. The persistence half additionally
   *     refuses to write anything while the initial password is still in use,
   *     so such a session can never reach the file in the first place.
   *
   * `tempOTP` is never written: a binding in progress simply re-runs after a
   * restart.
   *
   * @returns {Array<{token: string, expiresAt: number, otpVerified: boolean}>}
   */
  #snapshot() {
    const now = Date.now()
    const rows = []
    for (const [token, session] of this.sessions) {
      if (session.expiresAt <= now) continue
      if (session.needsOnboarding) continue
      rows.push({ token, expiresAt: session.expiresAt, otpVerified: session.otpVerified === true })
    }
    return rows
  }

  /**
   * Persist the current table, tolerating failure (memory stays
   * authoritative; the session simply will not survive a restart).
   * @param {string} op - call site, for the failure report.
   */
  #persistBestEffort(op) {
    if (this.#frozen || !this.#persistEnabled || this.#storage === null) return
    try {
      this.#storage.save(this.#snapshot(), this.#binding)
    } catch (err) {
      this.#report(err, op)
    }
  }

  /**
   * Persist a REVOCATION, failing closed.
   *
   * A failed write means the file may still name the token we just dropped,
   * and the next boot would restore it. So the file is invalidated as well;
   * only when even that fails does the caller learn the revocation is not
   * durable (it must then refuse to report success).
   *
   * With the feature OFF there is no durable claim to make: the file is not
   * read at startup in that state and lib/gateway.js deletes any leftover
   * before it restores (see `dropPersistedTable`).
   *
   * @param {string} op
   * @returns {boolean} true when the on-disk table can no longer resurrect a
   *   revoked token (written, or invalidated); false when it still might.
   */
  #persistStrict(op) {
    if (this.#frozen) return false
    const storage = this.#storage
    if (storage === null || !this.#persistEnabled) return true
    try {
      storage.save(this.#snapshot(), this.#binding)
      return true
    } catch (err) {
      this.#report(err, op)
      return storage.discard(`revocation not persisted (${op})`)
    }
  }

  /**
   * Turn persistence ON, optionally restoring the persisted table (boot path).
   *
   * The panel's enable path passes `restore: false` because the authoritative
   * table at that moment is the live one in memory (an empty or stale file
   * must not resurrect tickets the operator has already revoked in process).
   *
   * @param {{restore?: boolean}} [options]
   * @returns {boolean} false when the store is retired or has no file half
   *   (memory-only embedder).
   */
  enablePersistence({ restore = false } = {}) {
    if (this.#frozen || this.#storage === null) return false
    this.#persistEnabled = true
    if (!restore) return true
    let restored
    try {
      this.#binding = this.#storage.binding?.()
      restored = this.#storage.load(this.#binding)
    } catch (err) {
      // The half never throws; this is the last line of defence so a load
      // problem can never keep the login page from being served.
      this.#report(err, 'load')
      return true
    }
    for (const row of restored) {
      if (this.sessions.has(row.token)) continue
      const session = new Session(row.expiresAt)
      session.otpVerified = row.otpVerified === true
      this.sessions.set(row.token, session)
    }
    return true
  }

  /**
   * Turn persistence OFF and make sure nothing is left on disk.
   *
   * The delete is attempted ALWAYS, even when the switch is already off: a
   * previous delete that failed must be retryable, and short-circuiting here
   * would report `durable: true` while the tickets are still on disk.
   *
   * @returns {boolean} true when no persisted table remains.
   */
  disablePersistence() {
    if (this.#frozen) return false
    this.#persistEnabled = false
    if (this.#storage === null) return true
    return this.#storage.discard('persistence disabled')
  }

  /**
   * Delete a persisted table WITHOUT touching the live switch.
   *
   * Called at startup when the effective decision is OFF, so a file written by
   * an earlier ON state (or left behind by a delete that failed) cannot be
   * restored by a later ON start.
   *
   * @returns {boolean} true when no persisted table remains.
   */
  dropPersistedTable() {
    if (this.#frozen) return false
    if (this.#storage === null) return true
    return this.#storage.discard('persistence off')
  }

  /**
   * Retire this instance.
   *
   * The gateway calls it after the listener closed and in-flight handlers
   * drained; from then on no write or delete may touch the session file, which
   * the next gateway instance owns.
   */
  freeze() {
    if (this.#frozen) return false
    this.#frozen = true
    this.#persistEnabled = false
    return true
  }

  /**
   * Adopt the session table carried over by the previous gateway instance of
   * the SAME deployment inside this process (re-apply hand-off — see the
   * `carriedSessionTables` note in lib/gateway.js). Rows come over as they
   * are: same process, same credentials, same bearer tokens — only expired
   * rows are dropped, as every restore path does.
   * @param {Map<string, Session>} rows
   * @param {import('./session-store.js').CredentialBinding} [binding]
   */
  loadCarried(rows, binding) {
    this.#binding = binding
    const now = Date.now()
    for (const [token, session] of rows) {
      if (session.expiresAt > now) this.sessions.set(token, session)
    }
  }

  /**
   * Write the current table now — the panel's "enable persistence" action,
   * where the live sessions must land on disk without waiting for the next
   * mutation.
   *
   * Best-effort by design: enabling a feature must not be able to lock the
   * operator out, and the sessions stay valid in memory either way. The
   * boolean only tells the caller whether the file is now in sync.
   *
   * @returns {boolean} whether the table was written.
   */
  persistNow() {
    if (this.#frozen || !this.#persistEnabled || this.#storage === null) return false
    try {
      this.#storage.save(this.#snapshot(), this.#binding)
      return true
    } catch (err) {
      this.#report(err, 'persist-now')
      return false
    }
  }

  /** Mint a new token under the credentials used for authentication.
   * @param {import('./session-store.js').CredentialBinding|null} [binding]
   */
  issue(binding = this.#storage?.binding?.()) {
    if (this.sessions.size === 0) this.#binding = binding
    else if (binding && (binding.password !== this.#binding?.password || binding.otp !== this.#binding?.otp
      || binding.cookie !== this.#binding?.cookie || binding.generation !== this.#binding?.generation)) {
      this.sessions.clear()
      this.#binding = binding
    } else if (binding === null) this.#binding = null
    const token = randomBytes(32).toString('hex')
    this.sessions.set(token, new Session(Date.now() + SESSION_TTL_SECONDS * 1000))
    this.#persistBestEffort('issue')
    return token
  }

  /** True when the token exists and has not expired; lazy-expires. */
  isValid(token) {
    if (token === undefined) return false
    const session = this.sessions.get(token)
    if (session === undefined) return false
    if (session.expiresAt <= Date.now()) {
      this.sessions.delete(token)
      return false
    }
    return true
  }

  /**
   * Drop one token (logout).
   *
   * The in-memory drop always happens. The boolean reports whether the
   * revocation is also durable — a caller that cannot make it durable must
   * surface that instead of claiming a clean logout.
   *
   * @returns {boolean} false when the on-disk table may still name this token.
   */
  revoke(token) {
    this.sessions.delete(token)
    return this.#persistStrict('revoke')
  }

  /**
   * Drop every token (password change, OTP enable/disable).
   * @returns {boolean} false when the on-disk table may still name a token.
   */
  revokeAll() {
    this.sessions.clear()
    return this.#persistStrict('revoke-all')
  }

  /** Set temporary OTP secret during setup. */
  setTempOTP(token, secret) {
    const session = this.sessions.get(token)
    if (session) {
      session.tempOTP = secret
    }
  }

  /** Get temporary OTP secret during setup. */
  getTempOTP(token) {
    const session = this.sessions.get(token)
    return session?.tempOTP || null
  }

  /** Clear temporary OTP secret after setup. */
  clearTempOTP(token) {
    const session = this.sessions.get(token)
    if (session) {
      session.tempOTP = null
    }
  }

  /**
   * Mark session as OTP-verified.
   *
   * @param {string} token
   * @param {{persist?: boolean}} [options] - `persist: false` skips the write.
   *   Used by the OTP-activation transition, which has just changed the
   *   credential binding: a write there would re-seal tickets minted under the
   *   OLD binding with the NEW fingerprint before they are revoked, so a crash
   *   in that window could restore them (see ADR-0002).
   */
  markOTPVerified(token, { persist = true } = {}) {
    const session = this.sessions.get(token)
    if (session) {
      session.otpVerified = true
      // Best-effort: a lost write only costs the 2FA step after a restart.
      if (persist) this.#persistBestEffort('mark-otp-verified')
    }
  }

  /** Check if session has OTP verification completed. */
  isOTPVerified(token) {
    const session = this.sessions.get(token)
    return session?.otpVerified || false
  }

  /**
   * Mark a session as logged in with the initial password (owes onboarding).
   *
   * Persisted STRICTLY, like a revocation: the flag is a privilege reduction,
   * and a stale on-disk copy that predates it would restore the session
   * WITHOUT the flag — letting the one-time initial password stay valid
   * forever. (The gateway additionally refuses to persist anything at all
   * while the initial password is in use, so in practice nothing about such a
   * session reaches the disk; this makes the invariant hold on its own.)
   *
   * @returns {boolean} false when the on-disk table may still name this token
   *   without the flag.
   */
  markNeedsOnboarding(token) {
    const session = this.sessions.get(token)
    if (session === undefined) return true
    session.needsOnboarding = true
    return this.#persistStrict('needs-onboarding')
  }

  /** Whether the session still owes the onboarding step. */
  isNeedsOnboarding(token) {
    const session = this.sessions.get(token)
    return session?.needsOnboarding || false
  }
}

/** Parse the Cookie header and return the gateway session cookie's value, if any. */
export function tokenFromCookieHeader(cookieHeader, cookieName = COOKIE_NAME) {
  if (cookieHeader === undefined) return undefined
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=')
    if (eq === -1) continue
    if (part.slice(0, eq).trim() === cookieName) {
      return part.slice(eq + 1).trim() || undefined
    }
  }
  return undefined
}

/**
 * Whether this request reached the gateway over an encrypted link, as far as
 * the gateway can tell: a TLS socket of its own (`socket.encrypted`) or the
 * `X-Forwarded-Proto: https` a reverse proxy sets when it terminates TLS.
 *
 * The header is deliberately trusted without a trusted-proxy allowlist. It is
 * per-request and self-directed — a client forging `https` only makes its OWN
 * cookie Secure, which its plain-HTTP user agent then refuses to store (a
 * self-inflicted lockout), and forging `http` only downgrades that same
 * client. No cross-client gain exists, so there is nothing to fence off; a
 * multi-hop header list is read at the first (closest-proxy) entry.
 */
export function requestIsSecure(req) {
  if (req?.socket?.encrypted === true) return true
  const forwarded = req?.headers?.['x-forwarded-proto']
  const first = (Array.isArray(forwarded) ? forwarded[0] : forwarded)
  if (typeof first !== 'string') return false
  return first.split(',')[0].trim().toLowerCase() === 'https'
}

/** Set-Cookie value for a fresh token. HttpOnly + SameSite=Strict always;
 * `secure` adds the Secure attribute. Plain-HTTP deployments leave it off:
 * a Secure cookie is never sent back over http, so forcing it there would
 * break the login instead of protecting it. */
export function sessionCookie(token, secure = false, cookieName = COOKIE_NAME) {
  return `${cookieName}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_TTL_SECONDS}${secure ? '; Secure' : ''}`
}

/** The ONE Secure decision for a cookie under a policy mode: pinned true/false
 * win outright, 'auto' follows the request transport. Every cookie minting
 * site (gateway login/logout/clear, the panel's post-save reissue) derives
 * its Secure attribute from here — a new transport signal needs exactly one
 * edit. */
export function secureForPolicy(mode, req) {
  if (mode === true) return true
  if (mode === false) return false
  return requestIsSecure(req)
}

/** Expired-cookie value used on logout. `secure` mirrors the attribute the
 * session cookie was set with, so the clearing cookie matches it. */
export function expiredCookie(secure = false, cookieName = COOKIE_NAME) {
  return `${cookieName}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure ? '; Secure' : ''}`
}
