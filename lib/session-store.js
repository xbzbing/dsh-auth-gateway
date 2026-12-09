/**
 * Optional on-disk persistence for the gateway session table.
 *
 * DEFAULT OFF. The session table is in-memory by design (lib/auth.js); this
 * module exists so an operator can opt into surviving a dsh restart without
 * weakening the security model. Every decision below is a security decision:
 *
 *   1. Sealed at rest. The table is AES-256-GCM sealed with the SAME master
 *      key as the OTP secret (lib/otp-crypto.js) before it is written, so a
 *      leaked `sessions.json` alone is ciphertext. The key file lives in the
 *      same directory, so this only defends a single-file disclosure — a
 *      whole-directory or whole-`$DSH_HOME` backup carries the key too. Real
 *      isolation needs `DSH_AUTH_GATEWAY_MASTER_KEY` (key never on disk).
 *   2. Bound to credential state. The file records a fingerprint of
 *      `password.json` and of the OTP binding (enabled + sealed secret). Any
 *      mismatch at load time discards the WHOLE table. That makes the two
 *      "revoke everything" transitions (password change, OTP enable/disable)
 *      fail closed even when the write that should have recorded them failed:
 *      a stale file can never resurrect tickets minted under an old password
 *      or an old second factor.
 *   3. Never persists a session that still owes onboarding, and never persists
 *      `tempOTP` (a binding in progress). A restored session is therefore
 *      always a fully-onboarded one; an onboarding session simply re-runs the
 *      flow after a restart.
 *   4. Atomic + owner-only, like every other credential file: temp file,
 *      rename, 0600 file in a 0700 directory.
 *   5. Load never throws into the login path. Every failure degrades to an
 *      empty table and is reported through `onError`, so a corrupt file, a
 *      rotated master key or a missing key cannot keep the login page from
 *      being served.
 *
 * The single-token revocation path is the one case that cannot be covered by
 * the credential binding; lib/auth.js handles it by invalidating the file
 * (see `SessionStore#revoke`).
 */

import { createHash } from 'node:crypto'
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { credentialDir, ensureCredentialDir } from './paths.js'
import { seal, unseal } from './otp-crypto.js'
import { passwordFilePath } from './store.js'
import { otpFilePath, hasOTP } from './otp-store.js'

/** Absolute path of the persisted session table. */
export function sessionFilePath() {
  return join(credentialDir(), 'sessions.json')
}

/** On-disk format version; a mismatch is treated as an unreadable file. */
const FORMAT_VERSION = 1

/** Tokens are `randomBytes(32).toString('hex')` — exactly 64 lowercase hex. */
const TOKEN_PATTERN = /^[0-9a-f]{64}$/

/**
 * Upper bound on restored sessions. The file is sealed with our own key, so
 * this is not an attacker-controlled input in any realistic threat model; it
 * is a memory-safety rail for a pathological (or hand-edited) file.
 */
const MAX_RESTORED_SESSIONS = 512

/**
 * @typedef {object} PersistedSession
 * @property {string} token - 64-char hex session token.
 * @property {number} expiresAt - epoch ms; entries at or past it are dropped.
 * @property {boolean} otpVerified - whether 2FA was completed for this session.
 */

/**
 * @typedef {object} CredentialBinding
 * @property {string|null} password - fingerprint of password.json (null = absent).
 * @property {string|null} otp - fingerprint of the OTP binding (null = unbound).
 */

/** sha256 hex of a string, or null for an empty/absent value. */
function fingerprint(value) {
  return value === null ? null : createHash('sha256').update(value).digest('hex')
}

/**
 * Fingerprint meaning "no password record exists". Deliberately NOT `null`:
 * `null` is also what a file written while no password existed would record,
 * and `null === null` would then match — letting tickets minted BEFORE a
 * `dsh-auth-gateway-reset` (which deletes password.json) survive that reset.
 * A sentinel no real fingerprint can ever equal makes that state unmatchable,
 * so a reset invalidates the persisted table by construction.
 */
const NO_PASSWORD = 'absent'

/**
 * Fingerprint of the current password record. `password.json` only changes on
 * `setPassword`, so this is stable across logins and changes exactly when the
 * "revoke every session" rule must apply.
 * @returns {string|null}
 */
function passwordFingerprint() {
  const path = passwordFilePath()
  if (!existsSync(path)) return NO_PASSWORD
  try {
    return fingerprint(readFileSync(path, 'utf8'))
  } catch {
    // Unreadable password record: the gateway will fail logins loudly anyway.
    // An unreadable record mismatches any stored binding, which discards the
    // table — the safe direction.
    return NO_PASSWORD
  }
}

/**
 * Fingerprint of the OTP binding. Deliberately narrow: `enabled` plus the
 * SEALED secret, never `lastCounter` (the anti-replay watermark) and never the
 * backup-code list — both change on ordinary successful logins, and a binding
 * that moved on every login would discard the table on every restart.
 * @returns {string|null}
 */
function otpFingerprint() {
  const path = otpFilePath()
  if (!existsSync(path)) return null
  try {
    const record = JSON.parse(readFileSync(path, 'utf8'))
    if (record?.enabled !== true || typeof record.secret !== 'string') return null
    return fingerprint(record.secret)
  } catch {
    // A corrupt record must not silently read as "unbound and therefore
    // fine": null mismatches a stored binding, so the table is discarded and
    // the operator sees the load failure through onError.
    return null
  }
}

/**
 * The credential state this table must be consistent with.
 * @returns {CredentialBinding}
 */
export function credentialBinding() {
  return { password: passwordFingerprint(), otp: otpFingerprint() }
}

/** Whether two bindings describe the same credential state. */
function sameBinding(a, b) {
  return a?.password === b?.password && a?.otp === b?.otp
}

/**
 * Validate one persisted entry. Returns null for anything that is not exactly
 * a live session record — a malformed token, a non-numeric expiry, an expired
 * entry — so a hand-edited or partially written file can only ever SHRINK the
 * restored table.
 * @param {unknown} entry
 * @param {number} now
 * @returns {PersistedSession|null}
 */
function normalizeEntry(entry, now) {
  if (entry === null || typeof entry !== 'object') return null
  const { token, expiresAt, otpVerified } = /** @type {Record<string, unknown>} */ (entry)
  if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) return null
  if (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt)) return null
  if (expiresAt <= now) return null
  return { token, expiresAt, otpVerified: otpVerified === true }
}

/**
 * Build the persistence half of the session table.
 *
 * @param {object} [options]
 * @param {(err: Error, op: string) => void} [options.onError] - sink for every
 *   failure (load degradation, discarded binding, failed invalidation). `op`
 *   names the step (`load`, `discard`, `limit`) so the audit trail says what
 *   failed. Never throws.
 * @param {() => boolean} [options.canPersist] - gate evaluated on every load
 *   and save. The gateway passes `() => !isInitialPassword()`: while the
 *   one-time initial password is still in use the table is NOT persisted at
 *   all (and a file left over from an earlier state is dropped), so a session
 *   that owes onboarding can never reach the disk. Omitted → always allowed.
 * @returns {{
 *   load: () => PersistedSession[],
 *   save: (sessions: PersistedSession[]) => void,
 *   clear: () => void,
 *   discard: (reason: string) => boolean,
 * }}
 */
export function createSessionPersistence({ onError, canPersist } = {}) {
  const report = (err, op) => {
    if (typeof onError !== 'function') return
    try {
      onError(err instanceof Error ? err : new Error(String(err)), op)
    } catch {
      // A broken sink must never break the auth path either.
    }
  }

  /** Whether the current credential state allows a table on disk at all. */
  const allowed = () => (typeof canPersist === 'function' ? canPersist() !== false : true)

  /**
   * Read and validate the persisted table.
   *
   * Never throws: an unreadable file, a wrong version, a master key that no
   * longer opens the ciphertext, or a credential binding that moved all
   * degrade to an empty table (plus an onError report), because refusing to
   * serve the login page over a stale session file would be a worse failure
   * than making everyone log in again.
   *
   * @returns {PersistedSession[]} the live sessions to restore.
   */
  function load() {
    let permitted
    try {
      permitted = allowed()
    } catch (err) {
      // The gate reads the credential files; a corrupt or temporarily
      // unreadable password record must take the SAME fail-closed path as a
      // mismatch. Leaving the file in place would let it become loadable again
      // as soon as the credential files look healthy (ADR-0002 §7).
      report(new Error(
        'dsh-auth-gateway: 无法判定会话文件是否仍与凭据状态一致，已整表丢弃并删除该文件: '
        + `${err instanceof Error ? err.message : String(err)}`,
      ), 'load')
      discard('凭据状态无法读取')
      return []
    }
    if (!permitted) {
      // First-run state (the initial password is still in use): no ticket may
      // be restored, and a file left behind by an earlier state must not
      // become loadable later either.
      discard('初始密码仍在使用')
      return []
    }
    const path = sessionFilePath()
    if (!existsSync(path)) return []
    let record
    try {
      record = JSON.parse(readFileSync(path, 'utf8'))
    } catch (err) {
      report(new Error(`dsh-auth-gateway: 会话文件无法解析（${path}），本次按空会话表启动: ${err.message}`), 'load')
      discard('文件无法解析')
      return []
    }
    if (record?.version !== FORMAT_VERSION) {
      report(new Error(`dsh-auth-gateway: 会话文件版本不受支持（${String(record?.version)}），本次按空会话表启动`), 'load')
      discard('文件版本不受支持')
      return []
    }
    if (!sameBinding(record.binding, credentialBinding())) {
      // Fail closed: the credentials changed since these tickets were minted
      // (password change, OTP enable/disable, or a restore from backup), so
      // every one of them must die — including when the write that should
      // have recorded the revocation failed.
      report(new Error(
        'dsh-auth-gateway: 会话文件与当前凭据状态不一致（密码或 OTP 已变更），'
        + '已整表丢弃并删除该文件——恢复的旧票据不再有效',
      ), 'load')
      discard('凭据状态已变更')
      return []
    }
    let entries
    try {
      entries = JSON.parse(unseal(record.sealed))
    } catch (err) {
      report(new Error(
        'dsh-auth-gateway: 会话文件无法解密（主密钥缺失/已轮换，或密文损坏），本次按空会话表启动: '
        + `${err instanceof Error ? err.message : String(err)}`,
      ), 'load')
      // Drop it: if the key later reappears (a restored backup, a fixed env
      // var) the file would become readable again and these tickets would
      // come back — after the operator was told they were gone.
      discard('文件无法解密')
      return []
    }
    if (!Array.isArray(entries)) {
      report(new Error('dsh-auth-gateway: 会话文件内容不是数组，本次按空会话表启动'), 'load')
      discard('文件内容不是数组')
      return []
    }
    const now = Date.now()
    /** @type {PersistedSession[]} */
    const restored = []
    const seen = new Set()
    for (const entry of entries) {
      const normalized = normalizeEntry(entry, now)
      if (normalized === null || seen.has(normalized.token)) continue
      seen.add(normalized.token)
      restored.push(normalized)
      if (restored.length >= MAX_RESTORED_SESSIONS) {
        report(new Error(`dsh-auth-gateway: 会话文件超过 ${MAX_RESTORED_SESSIONS} 条，仅恢复前 ${MAX_RESTORED_SESSIONS} 条`), 'limit')
        break
      }
    }
    return restored
  }

  /**
   * Write the table (sealed, atomic, owner-only). An empty table DELETES the
   * file instead of writing an empty one, so a fully revoked table leaves no
   * tickets on disk at all.
   *
   * Throws on failure — the caller decides whether that is fatal. `issue()`
   * degrades to memory, `revoke()` must not (see lib/auth.js).
   *
   * @param {PersistedSession[]} sessions
   */
  function save(sessions) {
    let permitted
    try {
      permitted = allowed()
    } catch (err) {
      // Same fail-closed direction as load(): never write a table whose
      // credential state cannot be read, and say why instead of surfacing a
      // bare JSON.parse error. The caller (SessionStore) then invalidates the
      // file, because a write that did not happen cannot be trusted either.
      throw new Error(
        'dsh-auth-gateway: 无法判定凭据状态，会话文件未写入: '
        + `${err instanceof Error ? err.message : String(err)}`,
      )
    }
    if (!permitted) {
      // Nothing may be written while the initial password is in use; drop any
      // file an earlier state left behind so it cannot be loaded later.
      clear()
      return
    }
    const now = Date.now()
    // Keep the table bounded the same way load() bounds it, so a save can
    // never write entries the next boot would silently drop. Newest first:
    // the tickets about to expire are the ones worth losing.
    let live = sessions
      .filter((session) => session.expiresAt > now)
      .sort((a, b) => b.expiresAt - a.expiresAt)
    if (live.length > MAX_RESTORED_SESSIONS) {
      report(new Error(
        `dsh-auth-gateway: 会话表超过 ${MAX_RESTORED_SESSIONS} 条，仅持久化最新 ${MAX_RESTORED_SESSIONS} 条`,
      ), 'limit')
      live = live.slice(0, MAX_RESTORED_SESSIONS)
    }
    if (live.length === 0) {
      clear()
      return
    }
    const record = {
      version: FORMAT_VERSION,
      updatedAt: Date.now(),
      binding: credentialBinding(),
      // NEVER mint a master key from a session write when an OTP secret
      // exists: a freshly generated key would silently invalidate otp.json
      // (its ciphertext would then fail GCM auth as "corrupted or sealed
      // under a different key"), hiding the real "master key missing" cause.
      // With no otp.json there is nothing to invalidate, so first use may
      // create the key exactly as the OTP enable path does.
      sealed: seal(JSON.stringify(live), { generateIfMissing: !hasOTP() }),
    }
    ensureCredentialDir()
    const target = sessionFilePath()
    const tmp = `${target}.tmp`
    writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 })
    renameSync(tmp, target)
  }

  /**
   * Drop the persisted table. Idempotent; throws only on a real failure.
   */
  function clear() {
    rmSync(sessionFilePath(), { force: true })
    rmSync(`${sessionFilePath()}.tmp`, { force: true })
  }

  /**
   * Best-effort invalidation used when a revocation could not be persisted:
   * delete the file so the revoked tickets cannot come back on the next boot.
   * Reports (never throws) when even the delete fails — the caller then has
   * to treat the revocation as non-durable.
   * @param {string} reason
   * @returns {boolean} whether the file is gone.
   */
  function discard(reason) {
    try {
      clear()
      return true
    } catch (err) {
      report(new Error(`dsh-auth-gateway: 会话文件作废失败（${reason}）: ${err instanceof Error ? err.message : String(err)}`), 'discard')
      return false
    }
  }

  return { load, save, clear, discard }
}
