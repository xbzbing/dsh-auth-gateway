/**
 * In-memory session tokens and cookie handling.
 *
 * Session model: a random 256-bit token per login, kept in process
 * memory with an expiry. By default a dsh restart logs everyone out — the
 * documented behaviour (see docs/zh/SECURITY.md「已知限制」). The optional
 * persistence half (lib/session-store.js, OFF unless the operator enables it)
 * lets the table survive a restart; see {@link SessionStore#setPersistence}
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

/** One live session. */
class Session {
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
 * Persistence is opt-in and injected: the store never touches the filesystem
 * itself, it only calls the persistence half it was given. That keeps this
 * file free of I/O and lets the durability rules live in one place:
 *
 *   - `issue()` and the OTP flag mutation persist BEST-EFFORT. A failed write
 *     leaves the session in memory only, which is exactly the pre-persistence
 *     behaviour — never a login that fails because a disk hiccupped.
 *   - `revoke()` / `revokeAll()` persist STRICTLY and report whether the
 *     revocation is durable. A logout that could not be recorded must not be
 *     reported as a success: the ticket may still be on disk and would come
 *     back on the next boot.
 */
export class SessionStore {
  /**
   * @param {object} [options]
   * @param {object} [options.persistence] - persistence half from
   *   lib/session-store.js (`load` / `save` / `clear` / `discard`). Absent →
   *   the table is memory-only, the historical behaviour.
   * @param {(err: Error, op: string) => void} [options.onPersistError] - sink
   *   for persistence failures; the gateway turns it into a console warning
   *   plus an audit event.
   */
  constructor({ persistence = null, onPersistError } = {}) {
    /** @type {Map<string, Session>} */
    this.sessions = new Map()
    this.#persistence = persistence
    this.#onPersistError = typeof onPersistError === 'function' ? onPersistError : null
  }

  /** Optional persistence half; null = memory-only. */
  #persistence = null

  /** Failure sink for persistence problems. */
  #onPersistError = null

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
    if (this.#persistence === null) return
    try {
      this.#persistence.save(this.#snapshot())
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
   * @param {string} op
   * @returns {boolean} true when the on-disk table can no longer resurrect a
   *   revoked token (written, or invalidated); false when it still might.
   */
  #persistStrict(op) {
    if (this.#persistence === null) return true
    try {
      this.#persistence.save(this.#snapshot())
      return true
    } catch (err) {
      this.#report(err, op)
      return this.#persistence.discard(`revocation not persisted (${op})`)
    }
  }

  /**
   * Attach (or detach) the persistence half at runtime — the settings panel
   * toggles it without a restart.
   *
   * Attaching with `restore: true` loads the persisted table; the panel's
   * enable path passes `restore: false` because the authoritative table at
   * that moment is the live one in memory (an empty or stale file must not
   * resurrect tickets the operator has already revoked in this process).
   *
   * @param {object|null} persistence - lib/session-store.js half, or null to
   *   go back to memory-only.
   * @param {{restore?: boolean}} [options]
   */
  setPersistence(persistence, { restore = false } = {}) {
    this.#persistence = persistence
    if (persistence === null || !restore) return
    let restored
    try {
      restored = persistence.load()
    } catch (err) {
      this.#report(err, 'load')
      return
    }
    for (const row of restored) {
      if (this.sessions.has(row.token)) continue
      const session = new Session(row.expiresAt)
      session.otpVerified = row.otpVerified === true
      this.sessions.set(row.token, session)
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
    if (this.#persistence === null) return false
    try {
      this.#persistence.save(this.#snapshot())
      return true
    } catch (err) {
      this.#report(err, 'persist-now')
      return false
    }
  }

  /**
   * Detach persistence and drop the persisted table — the panel's "disable"
   * action. Turning the feature off must leave no tickets on disk, so the
   * file is deleted as part of detaching; a delete that fails is reported
   * (and the caller is told), because a leftover file is exactly what the
   * operator asked to get rid of.
   *
   * @returns {boolean} true when no persisted table remains.
   */
  detachPersistence() {
    const persistence = this.#persistence
    this.#persistence = null
    if (persistence === null) return true
    return persistence.discard('persistence disabled')
  }

  /** Mint a new token (hex, 64 chars) valid for SESSION_TTL_SECONDS. */
  issue() {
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

  /** Mark session as OTP-verified. */
  markOTPVerified(token) {
    const session = this.sessions.get(token)
    if (session) {
      session.otpVerified = true
      // Best-effort: a lost write only costs the 2FA step after a restart.
      this.#persistBestEffort('mark-otp-verified')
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

/** Parse the Cookie header and return the dsh_auth value, if any. */
export function tokenFromCookieHeader(cookieHeader) {
  if (cookieHeader === undefined) return undefined
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=')
    if (eq === -1) continue
    if (part.slice(0, eq).trim() === COOKIE_NAME) {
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
export function sessionCookie(token, secure = false) {
  return `${COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_TTL_SECONDS}${secure ? '; Secure' : ''}`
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
export function expiredCookie(secure = false) {
  return `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure ? '; Secure' : ''}`
}
