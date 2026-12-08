/**
 * Session persistence tests: lib/session-store.js plus the SessionStore
 * integration in lib/auth.js, and the panel route through a real gateway.
 *
 * The invariants under test are the security ones, not the plumbing:
 *   - the file is sealed (no plaintext token on disk) and owner-only;
 *   - a credential change (password / OTP) invalidates the WHOLE table on the
 *     next load, even when the revocation write failed;
 *   - a single revocation that cannot be persisted is reported as
 *     non-durable, and the file is invalidated instead;
 *   - a session that still owes onboarding never reaches the disk;
 *   - every unreadable / undecryptable / foreign state degrades to an empty
 *     table instead of breaking the login path.
 */

import { test, beforeEach, afterEach } from 'node:test'
import http from 'node:http'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, existsSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SessionStore, SESSION_TTL_SECONDS } from '../lib/auth.js'
import { LoginGateway } from '../lib/gateway.js'
import { createSessionPersistence, sessionFilePath, credentialBinding } from '../lib/session-store.js'
import { setPassword, isInitialPassword, hasPassword, passwordFilePath } from '../lib/store.js'
import { enableOTP, disableOTP } from '../lib/otp-store.js'
import { _resetMasterKeyCache, masterKeyPath } from '../lib/otp-crypto.js'

let home

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'dsh-auth-gateway-sessions-'))
  process.env.DSH_HOME = home
  // The master key is cached per process; a new temp home must resolve afresh.
  _resetMasterKeyCache()
})

afterEach(() => {
  delete process.env.DSH_HOME
  rmSync(home, { recursive: true, force: true })
})

/** A persistence half whose failures are collected instead of thrown. */
function persistenceWithErrors(options = {}) {
  const errors = []
  const persistence = createSessionPersistence({
    onError: (err) => errors.push(err),
    ...options,
  })
  return { persistence, errors }
}

test('persistence is off by default: a memory-only store writes nothing', async () => {
  await setPassword('GoodPass1')
  const store = new SessionStore()
  const token = store.issue()
  assert.equal(store.isValid(token), true)
  assert.equal(existsSync(sessionFilePath()), false, 'no file without a persistence half')
  assert.equal(store.revoke(token), true, 'memory-only revocation is trivially durable')
})

test('a new process restores token, TTL and the OTP-verified flag', async () => {
  await setPassword('GoodPass1')
  const first = new SessionStore({ persistence: createSessionPersistence() })
  const token = first.issue()
  first.markOTPVerified(token)

  // "Restart": a brand-new store over the same $DSH_HOME.
  const restored = new SessionStore({ persistence: createSessionPersistence(), persistenceEnabled: false })
  restored.enablePersistence({ restore: true })

  assert.equal(restored.isValid(token), true, 'the token must survive a restart')
  assert.equal(restored.isOTPVerified(token), true, '2FA must not be asked again')
  const session = restored.sessions.get(token)
  assert.ok(session.expiresAt > Date.now(), 'the original expiry is kept')
  assert.ok(session.expiresAt <= Date.now() + SESSION_TTL_SECONDS * 1000 + 1000)
})

test('the file is sealed: no plaintext token, and it is owner-only', async () => {
  await setPassword('GoodPass1')
  const store = new SessionStore({ persistence: createSessionPersistence() })
  const token = store.issue()

  const raw = readFileSync(sessionFilePath(), 'utf8')
  assert.ok(!raw.includes(token), 'the token must never appear in plaintext')
  assert.match(raw, /"sealed":\s*"v1\./, 'the table is stored as a v1 sealed blob')
  assert.equal(statSync(sessionFilePath()).mode & 0o777, 0o600, 'file must be 0600')
})

test('a revoked token does not come back after a restart', async () => {
  await setPassword('GoodPass1')
  const store = new SessionStore({ persistence: createSessionPersistence() })
  const keep = store.issue()
  const drop = store.issue()
  assert.equal(store.revoke(drop), true, 'the revocation must be durable')

  const next = new SessionStore({ persistence: createSessionPersistence(), persistenceEnabled: false })
  next.enablePersistence({ restore: true })
  assert.equal(next.isValid(drop), false, 'a revoked token must not be restored')
  assert.equal(next.isValid(keep), true, 'the other session survives')
})

test('revokeAll deletes the file, so nothing is left to restore', async () => {
  await setPassword('GoodPass1')
  const store = new SessionStore({ persistence: createSessionPersistence() })
  store.issue()
  store.issue()
  assert.ok(existsSync(sessionFilePath()))
  assert.equal(store.revokeAll(), true)
  assert.equal(existsSync(sessionFilePath()), false, 'an empty table leaves no file')

  const next = new SessionStore({ persistence: createSessionPersistence(), persistenceEnabled: false })
  next.enablePersistence({ restore: true })
  assert.equal(next.sessions.size, 0)
})

test('a failed revocation write invalidates the file and reports durability', async () => {
  await setPassword('GoodPass1')
  const real = createSessionPersistence()
  const token = new SessionStore({ persistence: real }).issue()

  // A store whose save() always fails (read-only disk, full volume, …).
  const failing = {
    load: () => real.load(),
    save: () => { throw new Error('ENOSPC: no space left on device') },
    clear: () => real.clear(),
    discard: (reason) => real.discard(reason),
  }
  const store = new SessionStore({ persistence: failing, persistenceEnabled: false })
  store.enablePersistence({ restore: true })
  assert.equal(store.isValid(token), true)

  assert.equal(store.revoke(token), true, 'invalidation makes the revocation durable')
  assert.equal(existsSync(sessionFilePath()), false, 'the file must be gone')

  // When even invalidation fails, the caller MUST learn the revocation is not
  // durable — that is the fail-closed contract.
  const stuck = {
    load: () => real.load(),
    save: () => { throw new Error('EROFS: read-only file system') },
    clear: () => { throw new Error('EROFS: read-only file system') },
    discard: () => false,
  }
  const store2 = new SessionStore({ persistence: stuck })
  const token2 = store2.issue()
  assert.equal(store2.revoke(token2), false, 'a non-durable revocation must be reported')
  assert.equal(store2.isValid(token2), false, 'memory is still authoritative')
})

test('a password change invalidates the persisted table even if the write failed', async () => {
  await setPassword('GoodPass1')
  const store = new SessionStore({ persistence: createSessionPersistence() })
  const token = store.issue()

  // The password changes while the revocation write fails: the file still
  // names the token, and only the credential binding can save us.
  const failing = {
    load: () => createSessionPersistence().load(),
    save: () => { throw new Error('EIO') },
    clear: () => { throw new Error('EIO') },
    discard: () => false,
  }
  const broken = new SessionStore({ persistence: failing, persistenceEnabled: false })
  broken.enablePersistence({ restore: true })
  await setPassword('GoodPass2')
  assert.equal(broken.revokeAll(), false, 'the write failed…')
  assert.ok(existsSync(sessionFilePath()), '…so the stale file is still there')

  const next = new SessionStore({ persistence: createSessionPersistence(), persistenceEnabled: false })
  next.enablePersistence({ restore: true })
  assert.equal(next.isValid(token), false,
    'the stale file must be discarded: its password fingerprint no longer matches')
})

test('enabling or disabling OTP invalidates the persisted table', async () => {
  await setPassword('GoodPass1')
  const store = new SessionStore({ persistence: createSessionPersistence() })
  const token = store.issue()

  await enableOTP({ secret: 'JBSWY3DPEHPK3PXP' })
  const afterEnable = new SessionStore({ persistence: createSessionPersistence(), persistenceEnabled: false })
  afterEnable.enablePersistence({ restore: true })
  assert.equal(afterEnable.isValid(token), false, 'a new second factor must invalidate old tickets')

  disableOTP()
  const afterDisable = new SessionStore({ persistence: createSessionPersistence(), persistenceEnabled: false })
  afterDisable.enablePersistence({ restore: true })
  assert.equal(afterDisable.sessions.size, 0)
})

test('a session that still owes onboarding is never written', async () => {
  await setPassword('GoodPass1')
  const store = new SessionStore({ persistence: createSessionPersistence() })
  const token = store.issue()
  store.markNeedsOnboarding(token)

  // The snapshot excludes it, so a save must not resurrect an onboarding
  // session (that would keep the one-time initial password valid forever).
  const next = new SessionStore({ persistence: createSessionPersistence(), persistenceEnabled: false })
  next.enablePersistence({ restore: true })
  assert.equal(next.isValid(token), false)
})

test('nothing is persisted while the initial password is still in use', async () => {
  await setPassword('GoodPass1', { initial: true })
  assert.equal(isInitialPassword(), true)
  const { persistence, errors } = persistenceWithErrors({ canPersist: () => !isInitialPassword() })
  const store = new SessionStore({ persistence })
  store.issue()
  assert.equal(existsSync(sessionFilePath()), false,
    'the initial-password state must never put tickets on disk')
  assert.deepEqual(errors, [], 'this is the designed behaviour, not a failure')

  // Once a personal password exists the same store starts persisting.
  await setPassword('GoodPass2')
  const token = store.issue()
  assert.ok(existsSync(sessionFilePath()), 'persistence resumes after onboarding')
  const next = new SessionStore({ persistence: createSessionPersistence(), persistenceEnabled: false })
  next.enablePersistence({ restore: true })
  assert.equal(next.isValid(token), true)
})

test('unreadable, foreign and undecryptable files all degrade to an empty table', async () => {
  await setPassword('GoodPass1')
  const path = sessionFilePath()

  // 1. Not JSON.
  writeFileSync(path, 'not json at all', { mode: 0o600 })
  let { persistence, errors } = persistenceWithErrors()
  assert.deepEqual(persistence.load(), [])
  assert.equal(errors.length, 1)

  // 2. Unknown format version.
  writeFileSync(path, JSON.stringify({ version: 99, sealed: 'v1.aa.bb.cc', binding: credentialBinding() }), { mode: 0o600 })
  ;({ persistence, errors } = persistenceWithErrors())
  assert.deepEqual(persistence.load(), [])
  assert.equal(errors.length, 1)

  // 3. Sealed under a different master key (GCM auth failure).
  writeFileSync(path, JSON.stringify({
    version: 1,
    binding: credentialBinding(),
    sealed: 'v1.00112233445566778899aabb.00112233445566778899aabbccddeeff.00112233',
  }), { mode: 0o600 })
  ;({ persistence, errors } = persistenceWithErrors())
  assert.deepEqual(persistence.load(), [])
  assert.equal(errors.length, 1, 'a foreign ciphertext must be reported, never trusted')

  // 4. Malformed entries inside a validly sealed table are dropped, not fatal.
  const real = createSessionPersistence()
  const store = new SessionStore({ persistence: real })
  const good = store.issue()
  const record = JSON.parse(readFileSync(path, 'utf8'))
  const { seal } = await import('../lib/otp-crypto.js')
  record.sealed = seal(JSON.stringify([
    { token: good, expiresAt: Date.now() + 60_000, otpVerified: true },
    { token: 'not-hex', expiresAt: Date.now() + 60_000, otpVerified: true },
    { token: 'b'.repeat(64), expiresAt: 'soon', otpVerified: true },
    { token: 'c'.repeat(64), expiresAt: Date.now() - 1000, otpVerified: true },
  ]))
  writeFileSync(path, JSON.stringify(record), { mode: 0o600 })
  const restored = createSessionPersistence().load()
  assert.deepEqual(restored.map((row) => row.token), [good], 'only the valid, live row survives')
})

test('a save that cannot write degrades to memory and keeps serving', async () => {
  await setPassword('GoodPass1')
  const real = createSessionPersistence()
  const failing = {
    load: () => real.load(),
    save: () => { throw new Error('ENOSPC') },
    clear: () => real.clear(),
    discard: (reason) => real.discard(reason),
  }
  const reported = []
  const store = new SessionStore({
    persistence: failing,
    onPersistError: (err, op) => reported.push([op, err.message]),
  })
  const token = store.issue()
  assert.equal(store.isValid(token), true, 'the login must not fail because of a disk error')
  assert.equal(reported.length, 1)
  assert.equal(reported[0][0], 'issue')
})

test('disabling persistence deletes the file (turning the feature off leaves nothing)', async () => {
  await setPassword('GoodPass1')
  const store = new SessionStore({ persistence: createSessionPersistence() })
  const token = store.issue()
  assert.ok(existsSync(sessionFilePath()))

  assert.equal(store.disablePersistence(), true)
  assert.equal(existsSync(sessionFilePath()), false)
  assert.equal(store.isValid(token), true, 'the live session is untouched')

  const next = new SessionStore({ persistence: createSessionPersistence(), persistenceEnabled: false })
  next.enablePersistence({ restore: true })
  assert.equal(next.isValid(token), false, 'nothing may be restored after disabling')
})

test('an unwritable credential directory does not break issuing', async () => {
  await setPassword('GoodPass1')
  const dir = join(home, 'auth-gateway')
  chmodSync(dir, 0o500)
  try {
    const reported = []
    const store = new SessionStore({
      persistence: createSessionPersistence(),
      onPersistError: (err, op) => reported.push(op),
    })
    const token = store.issue()
    assert.equal(store.isValid(token), true)
    assert.ok(reported.includes('issue'), 'the failure must be reported, not swallowed')
  } finally {
    chmodSync(dir, 0o700)
  }
})

test('a credential reset kills the persisted table (no resurrection after a restart)', async () => {
  // `dsh-auth-gateway-reset` deletes password.json while the gateway may still
  // be running. A long-lived process keeps its sessions in memory, so without
  // the "no password record at all" gate the next table write would record
  // them under the absent-password binding and the next boot would restore
  // them — a reset must invalidate every ticket, not just future ones.
  //
  // The gate under test is the one the GATEWAY wires (lib/gateway.js
  // #newSessionPersistence), so this goes through a real LoginGateway rather
  // than a hand-written canPersist — otherwise the test would pass even if the
  // wiring regressed.
  const upstream = http.createServer((req, res) => { res.writeHead(200); res.end('{}') })
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve))
  const upstreamPort = upstream.address().port

  const gateway = new LoginGateway({
    listenHost: '127.0.0.1', listenPort: 0,
    upstreamHost: '127.0.0.1', upstreamPort,
    sessionPersistence: true,
  })
  const audit = []
  gateway.onAuthEvent = (event) => audit.push(event)
  gateway.restorePersistedSessions()
  await gateway.start()
  try {
    await setPassword('GoodPass1')
    const preReset = gateway.sessions.issue()
    assert.ok(existsSync(sessionFilePath()), 'persistence is armed while a password exists')

    rmSync(passwordFilePath(), { force: true }) // the reset
    assert.equal(hasPassword(), false)

    // Any later mutation in the same (still running) process must not leave
    // tickets on disk.
    gateway.sessions.issue()
    assert.equal(existsSync(sessionFilePath()), false,
      'nothing may be persisted while no password record exists')
    assert.equal(gateway.sessions.isValid(preReset), true, 'memory stays authoritative')

    await gateway.close()
    const next = new LoginGateway({
      listenHost: '127.0.0.1', listenPort: 0,
      upstreamHost: '127.0.0.1', upstreamPort,
      sessionPersistence: true,
    })
    next.restorePersistedSessions()
    assert.equal(next.sessions.sessions.size, 0, 'no pre-reset ticket may be restored')
    assert.equal(next.sessions.isValid(preReset), false, 'a pre-reset ticket must never come back')
    await next.close()
  } finally {
    upstream.closeAllConnections()
    await new Promise((resolve) => upstream.close(resolve))
  }
})

test('a session write never mints a master key while an OTP secret exists', async () => {
  // Silently generating a key here would invalidate otp.json and turn the
  // diagnosable "master key missing" into "ciphertext corrupted / different
  // key" — the exact masking AGENTS.md forbids.
  await setPassword('GoodPass1')
  await enableOTP({ secret: 'JBSWY3DPEHPK3PXP' })
  _resetMasterKeyCache()
  const keyPath = masterKeyPath()
  rmSync(keyPath, { force: true })
  _resetMasterKeyCache()

  const reported = []
  const store = new SessionStore({
    persistence: createSessionPersistence({ onError: (err) => reported.push(err.message) }),
    onPersistError: (err, op) => reported.push(`${op}:${err.message}`),
  })
  const token = store.issue()

  assert.equal(existsSync(keyPath), false, 'a session write must NOT create a master key')
  assert.equal(store.isValid(token), true, 'the login itself still works')
  assert.ok(reported.length > 0, 'the write failure must be reported, not swallowed')
})

test('turning persistence off retries the delete after a failed one', async () => {
  await setPassword('GoodPass1')
  const real = createSessionPersistence()
  let failures = 1
  const flaky = {
    load: () => real.load(),
    save: (rows) => real.save(rows),
    clear: () => real.clear(),
    discard: (reason) => {
      if (failures > 0) { failures -= 1; return false }
      return real.discard(reason)
    },
  }
  const store = new SessionStore({ persistence: flaky })
  store.issue()
  assert.ok(existsSync(sessionFilePath()))

  assert.equal(store.disablePersistence(), false, 'the first delete fails')
  assert.ok(existsSync(sessionFilePath()), 'the ticket is still on disk')
  // The retry must ACTUALLY delete, not short-circuit on "already detached"
  // and report a durability it never achieved.
  assert.equal(store.disablePersistence(), true, 'the retry must not short-circuit')
  assert.equal(existsSync(sessionFilePath()), false)
})

test('a store with persistence off drops a table left by an earlier ON state', async () => {
  await setPassword('GoodPass1')
  const on = new SessionStore({ persistence: createSessionPersistence() })
  on.issue()
  assert.ok(existsSync(sessionFilePath()))

  // A later boot whose effective decision is OFF must clean up, otherwise a
  // subsequent ON start would restore tickets the operator believed were gone.
  const off = new SessionStore({ persistence: createSessionPersistence(), persistenceEnabled: false })
  assert.equal(off.dropPersistedTable(), true)
  assert.equal(existsSync(sessionFilePath()), false)

  const later = new SessionStore({ persistence: createSessionPersistence(), persistenceEnabled: false })
  later.enablePersistence({ restore: true })
  assert.equal(later.sessions.size, 0, 'nothing is left for a later ON boot')
})

test('an unreadable credential state discards the table instead of keeping it for later', async () => {
  await setPassword('GoodPass1')
  const store = new SessionStore({ persistence: createSessionPersistence() })
  const token = store.issue()
  assert.ok(existsSync(sessionFilePath()))

  const path = passwordFilePath()
  const original = readFileSync(path, 'utf8')
  writeFileSync(path, '{ not json', { mode: 0o600 })
  try {
    const reported = []
    const persistence = createSessionPersistence({ onError: (err, op) => reported.push(op) })
    const restored = new SessionStore({ persistence, persistenceEnabled: false })
    restored.enablePersistence({ restore: true })
    assert.equal(restored.isValid(token), false)
    assert.deepEqual(reported, ['load'], 'the gate failure is reported as a load failure')
    assert.equal(existsSync(sessionFilePath()), false,
      'the file must be deleted, not deferred until the credential file looks healthy again')
  } finally {
    writeFileSync(path, original, { mode: 0o600 })
  }

  const next = new SessionStore({ persistence: createSessionPersistence(), persistenceEnabled: false })
  next.enablePersistence({ restore: true })
  assert.equal(next.isValid(token), false, 'the old ticket must not come back')
})

test('a frozen store performs no further disk effects', async () => {
  await setPassword('GoodPass1')
  const store = new SessionStore({ persistence: createSessionPersistence() })
  const token = store.issue()
  const before = readFileSync(sessionFilePath(), 'utf8')

  store.freeze()
  assert.equal(store.revoke(token), false, 'a retired instance cannot promise durability')
  assert.equal(store.persistNow(), false)
  assert.equal(store.disablePersistence(), false)
  store.issue()
  assert.equal(readFileSync(sessionFilePath(), 'utf8'), before, 'the file stays untouched')
})

test('markOTPVerified can skip the write so activation cannot re-seal old tickets', async () => {
  await setPassword('GoodPass1')
  const store = new SessionStore({ persistence: createSessionPersistence() })
  const token = store.issue()
  const before = readFileSync(sessionFilePath(), 'utf8')

  store.markOTPVerified(token, { persist: false })
  assert.equal(store.isOTPVerified(token), true, 'the live flag still flips')
  assert.equal(readFileSync(sessionFilePath(), 'utf8'), before, 'the on-disk table is untouched')
})
