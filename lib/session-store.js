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
 *   2. Bound to credential state. The file records fingerprints of
 *      `password.json`, the OTP binding (enabled + sealed secret) and the
 *      effective session-cookie name plus its monotonic generation. Any
 *      mismatch at load time discards the WHOLE table. That makes the
 *      "revoke everything" transitions (password change, OTP enable/disable,
 *      cookie-name change) fail closed even when the write that should have
 *      recorded them failed or the process crashed: a stale file can never
 *      resurrect tickets minted under an old password, an old second factor
 *      or an old cookie name. The generation prevents a rename A → B → A
 *      from matching an old A table again. Legacy files without a cookie
 *      fingerprint restore only while the effective name equals the
 *      deployment config and its generation is still zero.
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
import { isSealed, seal, unseal } from './otp-crypto.js'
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
 * @property {string} password - fingerprint of the personal password record.
 * @property {string|null} otp - fingerprint of the OTP binding (null = unbound).
 * @property {string} [cookie] - fingerprint of the effective session-cookie
 *   name. Absent only in legacy files written before cookie-name binding.
 * @property {number|null} [generation] - monotonic epoch of the effective
 *   cookie name (null = the stored override record was unreadable). Absent
 *   only in legacy files written before the epoch existed.
 */

/**
 * Persisted session-cookie override state. `generation` starts at 0 when no
 * record exists, increases by one on every effective name change (including a
 * reset back to the deployment name), and is `null` when the stored record is
 * unreadable/invalid. `name: null` with a positive generation means the
 * deployment name is active after a prior panel change.
 * @typedef {object} CookieNameOverride
 * @property {string|null} name - panel override; null = deployment config.
 * @property {number|null} generation - monotonic epoch; null = unreadable record.
 */

/** sha256 hex of credential material. */
function fingerprint(value) {
  return createHash('sha256').update(value).digest('hex')
}

/**
 * Binding for both session carriers. Missing/initial/unreadable credentials
 * produce NO binding, never a value that could match another failed read.
 * Only a genuinely absent or disabled OTP is unbound. Counters and backup
 * codes are not binding material: ordinary verified logins update them.
 * @param {string} [cookieName] - effective session-cookie name; omitted for
 *   legacy password/OTP-only bindings.
 * @param {number|null} [generation=0] - monotonic cookie-name epoch; an
 *   invalid value is normalised to null so it can never match a real epoch.
 * @returns {CredentialBinding|null}
 */
export function credentialBinding(cookieName, generation = 0) {
  try {
    const raw = readFileSync(passwordFilePath(), 'utf8')
    const password = JSON.parse(raw)
    if (password?.initial === true || typeof password?.salt !== 'string' || !/^[a-f0-9]{32}$/.test(password.salt)
      || typeof password.hash !== 'string' || !/^[a-f0-9]{128}$/.test(password.hash)) return null
    let otp = null
    try {
      const record = JSON.parse(readFileSync(otpFilePath(), 'utf8'))
      if (record?.enabled === true && isSealed(record.secret)) {
        otp = fingerprint(record.secret)
      } else if (record?.enabled !== false) return null
    } catch (err) {
      if (err.code !== 'ENOENT') return null
    }
    return typeof cookieName === 'string'
      ? {
          password: fingerprint(raw),
          otp,
          cookie: fingerprint(cookieName),
          generation: Number.isSafeInteger(generation) && generation >= 0 ? generation : null,
        }
      : { password: fingerprint(raw), otp }
  } catch {
    return null
  }
}

/** Whether two bindings describe the same credential state. */
export function sameBinding(left, right) {
  if (left == null || right == null) return false
  if (left.password !== right.password || left.otp !== right.otp) return false
  // Password/OTP-only bindings (legacy files and standalone stores) have no
  // cookie fields. Cookie-bound bindings must carry a real numeric generation;
  // null means the override record was unreadable and must never match, not
  // even another null, so nothing minted in that state can be restored.
  if (left.cookie === undefined && right.cookie === undefined) {
    return left.generation === undefined && right.generation === undefined
  }
  return left.cookie === right.cookie
    && typeof left.generation === 'number' && typeof right.generation === 'number'
    && left.generation === right.generation
}

/** Legacy comparison for files written before the cookie-name binding existed. */
function sameLegacyBinding(left, right) {
  return left != null && right != null && left.password === right.password && left.otp === right.otp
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
 * @param {() => string|undefined} [options.cookieName] - effective session-cookie
 *   name for new bindings. Omitted in standalone stores/tests → bindings keep
 *   the legacy password/OTP shape.
 * @param {() => number|null} [options.cookieGeneration] - monotonic epoch for
 *   the effective cookie name. Defaults to 0 (no panel change ever recorded).
 * @param {() => boolean} [options.allowLegacyBinding] - whether a file without a
 *   cookie binding may be restored under the current deployment name. The
 *   gateway allows it only while the effective name equals the deployment
 *   config AND the generation is still zero, so an upgrade preserves sessions
 *   but a panel rename (or a later reset back to the same name) never does.
 * @returns {{
 *   binding: () => CredentialBinding|null,
 *   load: (binding?: CredentialBinding|null) => PersistedSession[],
 *   save: (sessions: PersistedSession[], binding?: CredentialBinding|null) => void,
 *   clear: () => void,
 *   discard: (reason: string) => boolean,
 * }}
 */
export function createSessionPersistence({ onError, canPersist, cookieName = () => undefined, cookieGeneration = () => 0, allowLegacyBinding = () => false } = {}) {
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

  /** Current binding, including the effective cookie name when the caller supplies it. */
  const currentBinding = () => credentialBinding(cookieName(), cookieGeneration())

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
  function load(binding = currentBinding()) {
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
    const legacy = record.binding !== null && typeof record.binding === 'object'
      && record.binding.cookie === undefined && record.binding.generation === undefined
    const bindingMatches = legacy && allowLegacyBinding()
      ? sameLegacyBinding(record.binding, binding)
      : sameBinding(record.binding, binding)
    if (!bindingMatches) {
      // Fail closed: the credentials changed since these tickets were minted
      // (password change, OTP enable/disable, or a restore from backup), so
      // every one of them must die — including when the write that should
      // have recorded the revocation failed.
      report(new Error(
        'dsh-auth-gateway: 会话文件与当前凭据状态不一致（密码、OTP 或 Cookie 名称/代际已变更），'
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
  function save(sessions, expectedBinding = undefined) {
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
    const binding = currentBinding()
    if (!binding || (expectedBinding !== undefined && !sameBinding(binding, expectedBinding))) {
      clear()
      throw new Error('dsh-auth-gateway: 凭据状态不可读或已变更，会话未写入磁盘')
    }
    const record = {
      version: FORMAT_VERSION,
      updatedAt: Date.now(),
      binding,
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

  return { binding: currentBinding, load, save, clear, discard }
}
