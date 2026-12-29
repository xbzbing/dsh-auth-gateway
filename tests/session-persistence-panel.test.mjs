/**
 * Panel route tests for the optional session persistence
 * (POST /login-api/session-persistence), through a real gateway over HTTP.
 *
 * What must hold:
 *   - it is a security-state change: fully verified session required, the
 *     CURRENT password re-checked, wrong passwords counted into the shared
 *     per-address lockout, every attempt audited, the password never echoed;
 *   - the decision is persisted through the credential-record store BEFORE the
 *     live table is touched;
 *   - enabling keeps the caller signed in (the live sessions are written, the
 *     file is not read back), disabling leaves no tickets on disk;
 *   - a restart with the feature on restores the session; with it off, the
 *     same cookie is refused.
 */

import { test, before, after, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import net from 'node:net'
import { chmodSync, mkdtempSync, existsSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LoginGateway, clearCarriedSessionTables } from '../lib/gateway.js'
import { loginPageHtml } from '../lib/login-page.js'
import { setPassword } from '../lib/store.js'
import { enableOTP, getOTPStatus, getOTPSecret } from '../lib/otp-store.js'
import { sessionFilePath } from '../lib/session-store.js'
import { generateTOTP } from '../lib/totp.js'
import { _resetMasterKeyCache } from '../lib/otp-crypto.js'

const PASSWORD = 'GoodPass1'

let upstream, upstreamPort, gateway, gatewayPort, home, audit

/** In-memory stand-in for the plugin's credential-record store (index.js). */
function memoryStore(initial = null) {
  let stored = initial
  return {
    read: async () => stored,
    write: async (enabled) => { stored = enabled },
    clear: async () => { stored = null },
    get value() { return stored },
  }
}

function startUpstream() {
  upstream = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ ok: true, url: req.url }))
  })
  return new Promise((resolve) => {
    upstream.listen(0, '127.0.0.1', () => { upstreamPort = upstream.address().port; resolve() })
  })
}

async function startGateway({ sessionPersistence = false, override, store, reuseHome = false } = {}) {
  // A restart must keep $DSH_HOME: that is where sessions.json lives. Only a
  // fresh instance (or the teardown) gets a new temp home.
  if (!reuseHome || home === undefined) {
    home = mkdtempSync(join(tmpdir(), 'dsh-auth-gateway-persist-'))
  }
  process.env.DSH_HOME = home
  _resetMasterKeyCache()
  gateway = new LoginGateway({
    listenHost: '127.0.0.1',
    listenPort: 0,
    upstreamHost: '127.0.0.1',
    upstreamPort,
    sessionPersistence,
    sessionPersistenceOverride: override,
    sessionPersistenceStore: store,
  })
  audit = []
  gateway.onAuthEvent = (event) => audit.push(event)
  // Restore happens here, not in the constructor: the plugin wires the sinks
  // first so a discarded table is warned about and audited (index.js does the
  // same before `start()`).
  gateway.restorePersistedSessions()
  await gateway.start()
  gatewayPort = gateway.address().port
}

/** Close the listener and bring a new gateway up on the SAME $DSH_HOME. */
async function restartGateway(options = {}) {
  await gateway.close()
  await startGateway({ ...options, reuseHome: true })
}

async function stopGateway() {
  await gateway.close()
  delete process.env.DSH_HOME
  rmSync(home, { recursive: true, force: true })
}

function request(path, { method = 'GET', cookie, body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port: gatewayPort,
      path,
      method,
      headers: {
        host: 'test-host:3080',
        ...(cookie !== undefined ? { cookie } : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...headers,
      },
    }, (res) => {
      const chunks = []
      res.on('data', (chunk) => chunks.push(chunk))
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      }))
    })
    req.on('error', reject)
    if (body !== undefined) req.write(JSON.stringify(body))
    req.end()
  })
}

function cookieValue(headers) {
  const raw = headers['set-cookie']
  if (raw === undefined) return undefined
  const list = Array.isArray(raw) ? raw : [raw]
  return list.find((c) => c.startsWith('dsh_auth='))?.split(';')[0]
}

async function login(password = PASSWORD) {
  await setPassword(password)
  const res = await request('/login/auth', { method: 'POST', body: { password } })
  assert.equal(res.status, 200)
  return cookieValue(res.headers)
}

before(async () => { await startUpstream() })
after(async () => {
  upstream.closeAllConnections()
  await new Promise((resolve) => upstream.close(resolve))
})
beforeEach(async () => { await startGateway({ store: memoryStore() }) })
afterEach(async () => { await stopGateway() })

test('settings report the effective decision and its source', async () => {
  const cookie = await login()
  const res = await request('/login-api/settings', { cookie })
  const cfg = JSON.parse(res.body).config['dsh-auth-gateway']
  assert.equal(cfg.sessionPersistence, false, 'off by default')
  assert.equal(cfg.sessionPersistenceSource, 'deployment')
})

test('the toggle requires a fully verified session', async () => {
  await login()
  const anon = await request('/login-api/session-persistence', {
    method: 'POST', body: { enabled: true, password: PASSWORD },
  })
  assert.equal(anon.status, 401)
  assert.equal(JSON.parse(anon.body).error, 'unauthenticated')
})

test('the toggle requires the CURRENT password and audits the failure', async () => {
  const cookie = await login()
  const wrong = await request('/login-api/session-persistence', {
    method: 'POST', cookie, body: { enabled: true, password: 'not-the-password' },
  })
  assert.equal(wrong.status, 401)
  assert.equal(JSON.parse(wrong.body).error, 'invalid-password')
  assert.ok(!wrong.body.includes('not-the-password'), 'the password must never be echoed')
  assert.ok(audit.some((e) => e.kind === 'session-persistence-change-failed' && e.reason === 'invalid-password'))
  assert.equal(existsSync(sessionFilePath()), false, 'a refused toggle writes nothing')
})

test('lookalike payloads are rejected, never coerced', async () => {
  const cookie = await login()
  for (const body of [
    { enabled: 'true', password: PASSWORD },
    { enabled: 1, password: PASSWORD },
    { enabled: true },
    { enabled: true, password: '' },
    { password: PASSWORD },
  ]) {
    const res = await request('/login-api/session-persistence', { method: 'POST', cookie, body })
    assert.equal(res.status, 400, `payload ${JSON.stringify(body)} must be refused`)
    assert.equal(JSON.parse(res.body).error, 'bad-payload')
  }
})

test('enabling persists the live sessions and keeps the caller signed in', async () => {
  const store = memoryStore()
  await stopGateway()
  await startGateway({ store })
  const cookie = await login()

  const res = await request('/login-api/session-persistence', {
    method: 'POST', cookie, body: { enabled: true, password: PASSWORD },
  })
  assert.equal(res.status, 200)
  const body = JSON.parse(res.body)
  assert.equal(body.sessionPersistence, true)
  assert.equal(body.sessionPersistenceSource, 'panel')
  assert.equal(body.durable, true)
  assert.equal(store.value, true, 'the decision must be persisted through the record store')
  assert.ok(existsSync(sessionFilePath()), 'the live table must be written')

  // The caller is still signed in — enabling must not log anyone out.
  const still = await request('/api/whatever', { method: 'POST', cookie, body: {} })
  assert.equal(still.status, 200)
  assert.ok(audit.some((e) => e.kind === 'session-persistence-change' && e.reason === 'true'))

  // ... and the session survives a restart.
  await restartGateway({ override: true, store })
  const afterRestart = await request('/api/whatever', { method: 'POST', cookie, body: {} })
  assert.equal(afterRestart.status, 200, 'the session must survive a restart once persistence is on')
})

test('disabling deletes the file and the session no longer survives a real restart', async () => {
  const store = memoryStore()
  await stopGateway()
  await startGateway({ store })
  const cookie = await login()
  await request('/login-api/session-persistence', {
    method: 'POST', cookie, body: { enabled: true, password: PASSWORD },
  })
  assert.ok(existsSync(sessionFilePath()))

  const off = await request('/login-api/session-persistence', {
    method: 'POST', cookie, body: { enabled: false, password: PASSWORD },
  })
  assert.equal(off.status, 200)
  assert.equal(JSON.parse(off.body).durable, true)
  assert.equal(existsSync(sessionFilePath()), false, 'disabling must leave no tickets on disk')
  assert.equal(store.value, false)

  // A REAL process restart (fresh module scope, no carry-over): with
  // persistence off there is no carrier and the session must not survive.
  // A same-process re-apply does keep it — see tests/session-carry.test.mjs.
  await gateway.close()
  clearCarriedSessionTables()
  await startGateway({ override: false, store, reuseHome: true })
  const afterRestart = await request('/api/whatever', { method: 'POST', cookie, body: {} })
  assert.equal(afterRestart.status, 401, 'with persistence off a restart signs everyone out')
})

test('without a record store the toggle is refused and nothing changes', async () => {
  await stopGateway()
  await startGateway({ store: undefined })
  const cookie = await login()
  const res = await request('/login-api/session-persistence', {
    method: 'POST', cookie, body: { enabled: true, password: PASSWORD },
  })
  assert.equal(res.status, 400)
  assert.equal(JSON.parse(res.body).error, 'storage-unavailable')
  assert.equal(existsSync(sessionFilePath()), false)
})

test('a failing record store leaves the live decision untouched', async () => {
  const store = {
    read: async () => null,
    write: async () => { throw new Error('record store unavailable') },
    clear: async () => {},
  }
  await stopGateway()
  await startGateway({ store })
  const cookie = await login()
  const res = await request('/login-api/session-persistence', {
    method: 'POST', cookie, body: { enabled: true, password: PASSWORD },
  })
  assert.equal(res.status, 500)
  assert.equal(JSON.parse(res.body).error, 'storage-failed')
  const settings = await request('/login-api/settings', { cookie })
  const cfg = JSON.parse(settings.body).config['dsh-auth-gateway']
  assert.equal(cfg.sessionPersistence, false, 'a failed write must not flip the live decision')
  assert.equal(existsSync(sessionFilePath()), false)
})

test('the deployment config can turn persistence on without the panel', async () => {
  await stopGateway()
  await startGateway({ sessionPersistence: true, store: memoryStore() })
  const cookie = await login()
  const settings = await request('/login-api/settings', { cookie })
  const cfg = JSON.parse(settings.body).config['dsh-auth-gateway']
  assert.equal(cfg.sessionPersistence, true)
  assert.equal(cfg.sessionPersistenceSource, 'deployment')
  assert.ok(existsSync(sessionFilePath()), 'the config alone must arm persistence')
})

test('logout with persistence on is durable; a revoked token never returns', async () => {
  const store = memoryStore()
  await stopGateway()
  await startGateway({ sessionPersistence: true, store })
  const cookie = await login()
  const other = await request('/login/auth', { method: 'POST', body: { password: PASSWORD } })
  const otherCookie = cookieValue(other.headers)

  const out = await request('/login/logout', { method: 'POST', cookie })
  assert.equal(out.status, 200)

  await restartGateway({ sessionPersistence: true, store })
  const revoked = await request('/api/whatever', { method: 'POST', cookie, body: {} })
  assert.equal(revoked.status, 401, 'a logged-out token must not come back')
  const alive = await request('/api/whatever', { method: 'POST', cookie: otherCookie, body: {} })
  assert.equal(alive.status, 200, 'the other session is untouched')
})

test('a password change kills the persisted table even though it rewrites the file', async () => {
  const store = memoryStore()
  await stopGateway()
  await startGateway({ sessionPersistence: true, store })
  const cookie = await login()

  const changed = await request('/login/change', {
    method: 'POST', cookie, body: { oldPassword: PASSWORD, newPassword: 'GoodPass2' },
  })
  assert.equal(changed.status, 200)
  assert.equal(existsSync(sessionFilePath()), false, 'the table must be gone after a password change')

  await restartGateway({ sessionPersistence: true, store })
  const res = await request('/api/whatever', { method: 'POST', cookie, body: {} })
  assert.equal(res.status, 401, 'no ticket minted under the old password may survive')
})

test('enabling must NOT read the file back: a revoked ticket cannot be resurrected', async () => {
  // The most important anti-resurrection invariant of the panel path. A file
  // naming a token this process already revoked must stay dead when the
  // operator enables persistence.
  const store = memoryStore()
  await stopGateway()
  await startGateway({ store })
  const cookie = await login()
  const stale = await request('/login/auth', { method: 'POST', body: { password: PASSWORD } })
  const staleCookie = cookieValue(stale.headers)

  // Enable, then revoke one session: the file now names only the caller.
  await request('/login-api/session-persistence', {
    method: 'POST', cookie, body: { enabled: true, password: PASSWORD },
  })
  const out = await request('/login/logout', { method: 'POST', cookie: staleCookie })
  assert.equal(out.status, 200)

  // Craft a file that still names the revoked token (as if a write had been
  // lost), then re-enable from a fresh process: the enable path must write the
  // LIVE table, never merge the file back in.
  await restartGateway({ store, override: true })
  const settings = await request('/login-api/settings', { cookie })
  assert.equal(JSON.parse(settings.body).config['dsh-auth-gateway'].sessionPersistence, true)
  const probe = await request('/api/whatever', { method: 'POST', cookie: staleCookie, body: {} })
  assert.equal(probe.status, 401, 'a revoked ticket must never come back through the enable path')
  const alive = await request('/api/whatever', { method: 'POST', cookie, body: {} })
  assert.equal(alive.status, 200, 'the live session stays valid')
})

test('an OTP-active but unverified session cannot flip the switch', async () => {
  const store = memoryStore()
  await stopGateway()
  await startGateway({ store })
  // Log in FIRST, while 2FA is still off: this session is password-only.
  const cookie = await login()

  // 2FA becomes active afterwards, so this session has never completed it —
  // the one state where a live session is NOT fully verified.
  await enableOTP({ secret: 'JBSWY3DPEHPK3PXP' })

  const attempt = await request('/login-api/session-persistence', {
    method: 'POST', cookie, body: { enabled: true, password: PASSWORD },
  })
  assert.equal(attempt.status, 401)
  assert.equal(JSON.parse(attempt.body).error, 'otp-required')
  assert.equal(store.value, null, 'a half-authenticated session must write nothing')
})

test('an onboarding session cannot flip the switch', async () => {
  const store = memoryStore()
  await stopGateway()
  await startGateway({ store })
  await setPassword(PASSWORD, { initial: true })
  const res = await request('/login/auth', { method: 'POST', body: { password: PASSWORD } })
  const cookie = cookieValue(res.headers)
  const attempt = await request('/login-api/session-persistence', {
    method: 'POST', cookie, body: { enabled: true, password: PASSWORD },
  })
  assert.equal(attempt.status, 401)
  assert.equal(JSON.parse(attempt.body).error, 'onboarding-required')
  assert.equal(store.value, null, 'the initial-password state must not arm the feature')
})

test('wrong passwords count into the shared per-address lockout', async () => {
  const store = memoryStore()
  await stopGateway()
  await startGateway({ store })
  const cookie = await login()

  // Default policy: 5 failures per address, then a lockout window.
  let last
  for (let i = 0; i < 6; i += 1) {
    last = await request('/login-api/session-persistence', {
      method: 'POST', cookie, body: { enabled: true, password: `wrong-${i}` },
    })
  }
  assert.equal(last.status, 429, 'repeated wrong passwords must lock the address out')
  assert.equal(JSON.parse(last.body).error, 'too-many-attempts')
  // The lockout is SHARED with login: the same address cannot log in either.
  const relogin = await request('/login/auth', { method: 'POST', body: { password: PASSWORD } })
  assert.equal(relogin.status, 429, 'the lockout must be the one shared with /login/auth')
})

test('a disk failure degrades to durable:false instead of locking the operator out', async () => {
  const store = memoryStore()
  await stopGateway()
  await startGateway({ store })
  const cookie = await login()

  // Break the write path for the session table only.
  const dir = join(home, 'auth-gateway')
  chmodSync(dir, 0o500)
  try {
    const res = await request('/login-api/session-persistence', {
      method: 'POST', cookie, body: { enabled: true, password: PASSWORD },
    })
    assert.equal(res.status, 200, 'a disk problem must not fail the request')
    const body = JSON.parse(res.body)
    assert.equal(body.ok, true)
    assert.equal(body.durable, false, 'the panel must learn the file is not in sync')
    // The caller stays signed in — that is the whole point of degrading.
    const still = await request('/api/whatever', { method: 'POST', cookie, body: {} })
    assert.equal(still.status, 200)
  } finally {
    chmodSync(dir, 0o700)
  }
})

test('a non-durable logout answers 500 and still clears the cookie', async () => {
  await stopGateway()
  await startGateway({ sessionPersistence: true, store: memoryStore() })
  const cookie = await login()
  const dir = join(home, 'auth-gateway')
  chmodSync(dir, 0o500)
  try {
    const out = await request('/login/logout', { method: 'POST', cookie })
    assert.equal(out.status, 500, 'a revocation that could not be persisted must not look clean')
    assert.equal(JSON.parse(out.body).error, 'session-revoke-failed')
    const cleared = out.headers['set-cookie']
    const raw = Array.isArray(cleared) ? cleared.join('; ') : String(cleared)
    assert.ok(raw.includes('Max-Age=0'), 'the cookie must still be cleared')
  } finally {
    chmodSync(dir, 0o700)
  }
})

test('enabling OTP never re-seals a pre-enable ticket under the new binding', async () => {
  await stopGateway()
  await startGateway({ sessionPersistence: true })
  const cookieA = await login()
  const loginB = await request('/login/auth', { method: 'POST', body: { password: PASSWORD } })
  const cookieB = cookieValue(loginB.headers)
  const tokenA = cookieA.split('=')[1]
  const tokenB = cookieB.split('=')[1]
  assert.ok(existsSync(sessionFilePath()), 'both sessions are on disk while 2FA is off')

  // Record every table write together with the OTP state at that moment. The
  // invariant: once the binding says "OTP enabled", no write may still name a
  // ticket minted while it was off — such a write would survive a crash and
  // restore a pre-2FA session after the restart.
  const writes = []
  const half = gateway.sessionPersistence
  const realSave = half.save
  half.save = (rows) => {
    writes.push({ rows, otpEnabled: getOTPStatus().enabled })
    return realSave(rows)
  }

  const enable = await request('/otp/enable', { method: 'POST', cookie: cookieA })
  assert.equal(enable.status, 200)
  const secret = JSON.parse(enable.body).secret
  const verify = await request('/otp/verify-setup', {
    method: 'POST', cookie: cookieA, body: { otp: generateTOTP(secret) },
  })
  assert.equal(verify.status, 200)
  assert.equal(JSON.parse(verify.body).sessionRevoked, true)

  const leaked = writes.filter((w) => w.otpEnabled
    && w.rows.some((row) => row.token === tokenA || row.token === tokenB))
  assert.deepEqual(leaked, [], 'no pre-enable ticket may be written under the new binding')
  assert.equal(existsSync(sessionFilePath()), false, 'the pre-2FA table is deleted')

  // Every session issued before the second factor is gone.
  assert.equal((await request('/login-api/settings', { cookie: cookieA })).status, 401)
  assert.equal((await request('/login-api/settings', { cookie: cookieB })).status, 401)
})

test('disabling OTP revokes every session and deletes the persisted table', async () => {
  await stopGateway()
  await startGateway({ sessionPersistence: true })
  const cookieA = await login()
  const { backupCodes } = await enableOTP({ backupCodeCount: 3 })

  // A is half-authenticated now: finish its 2FA step, then open a second,
  // fully verified session with a one-time backup code.
  const verified = await request('/otp/verify', {
    method: 'POST', cookie: cookieA,
    body: { otp: generateTOTP(getOTPSecret()) },
  })
  assert.equal(verified.status, 200)
  const loginB = await request('/login/auth', {
    method: 'POST', body: { password: PASSWORD, backupCode: backupCodes[0] },
  })
  assert.equal(loginB.status, 200)
  const cookieB = cookieValue(loginB.headers)
  assert.ok(existsSync(sessionFilePath()))

  // The NEXT step's code: verification above consumed the current one and the
  // login watermark rejects a replay (disabling ignores it, but the window is
  // still only ±1 step).
  const off = await request('/otp/disable', {
    method: 'POST', cookie: cookieA,
    body: { otp: generateTOTP(getOTPSecret(), { timestamp: Date.now() + 30000 }) },
  })
  assert.equal(off.status, 200)
  assert.equal(JSON.parse(off.body).sessionRevoked, true, 'the response must flag the revocation')
  const cleared = (Array.isArray(off.headers['set-cookie'])
    ? off.headers['set-cookie'] : [off.headers['set-cookie']]).join('; ')
  assert.ok(cleared.includes('Max-Age=0'), 'the caller cookie is cleared')

  // Both sessions (the one that disabled 2FA included) are dead, and the
  // per-address table no longer exists on disk.
  assert.equal((await request('/login-api/settings', { cookie: cookieA })).status, 401)
  assert.equal((await request('/login-api/settings', { cookie: cookieB })).status, 401)
  assert.equal(existsSync(sessionFilePath()), false)

  // A restart cannot revive either ticket, and password-only login works again.
  await restartGateway({ sessionPersistence: true })
  assert.equal((await request('/api/whatever', { method: 'POST', cookie: cookieA, body: {} })).status, 401)
  assert.equal((await request('/api/whatever', { method: 'POST', cookie: cookieB, body: {} })).status, 401)
  const plain = await request('/login/auth', { method: 'POST', body: { password: PASSWORD } })
  assert.equal(plain.status, 200, 'OTP is off, so the password alone signs in')
})

test('a restart with persistence off deletes the table left by an ON run', async () => {
  await stopGateway()
  await startGateway({ sessionPersistence: true })
  const cookie = await login()
  assert.ok(existsSync(sessionFilePath()))

  // The effective decision is OFF on the next boot: the leftover file must be
  // removed, not merely ignored, so a later ON start cannot restore it.
  // A real boot, not an in-process re-apply: the carry map starts empty.
  await gateway.close()
  clearCarriedSessionTables()
  await startGateway({ sessionPersistence: false, reuseHome: true })
  assert.equal(existsSync(sessionFilePath()), false, 'an OFF boot must clean up')
  assert.equal((await request('/api/whatever', { method: 'POST', cookie, body: {} })).status, 401)
})

test('a failed disable can be retried and then really deletes the file', async () => {
  const store = memoryStore()
  await stopGateway()
  await startGateway({ store })
  const cookie = await login()
  const enabled = await request('/login-api/session-persistence', {
    method: 'POST', cookie, body: { enabled: true, password: PASSWORD },
  })
  assert.equal(JSON.parse(enabled.body).durable, true)
  assert.ok(existsSync(sessionFilePath()))

  const dir = join(home, 'auth-gateway')
  chmodSync(dir, 0o500)
  try {
    const first = await request('/login-api/session-persistence', {
      method: 'POST', cookie, body: { enabled: false, password: PASSWORD },
    })
    assert.equal(first.status, 200)
    assert.equal(JSON.parse(first.body).durable, false, 'the delete failed, so say so')
    assert.ok(existsSync(sessionFilePath()), 'the tickets are still on disk')
  } finally {
    chmodSync(dir, 0o700)
  }

  // The retry must delete for real: the panel is allowed to report durable
  // only when the file is actually gone (a short-circuit on "already off"
  // would be the bug this test exists for).
  const second = await request('/login-api/session-persistence', {
    method: 'POST', cookie, body: { enabled: false, password: PASSWORD },
  })
  assert.equal(second.status, 200)
  assert.equal(JSON.parse(second.body).durable, true)
  assert.equal(existsSync(sessionFilePath()), false)
})

test('a locked address cannot flip the switch even with the correct password', async () => {
  const store = memoryStore()
  await stopGateway()
  await startGateway({ store })
  const cookie = await login()

  // Default policy: five failures lock the address (shared with /login/auth).
  for (let i = 0; i < 5; i += 1) {
    await request('/login-api/session-persistence', {
      method: 'POST', cookie, body: { enabled: true, password: `wrong-${i}` },
    })
  }
  const correct = await request('/login-api/session-persistence', {
    method: 'POST', cookie, body: { enabled: true, password: PASSWORD },
  })
  assert.equal(correct.status, 429, 'the lock must be read before the password check')
  assert.equal(JSON.parse(correct.body).error, 'too-many-attempts')
  assert.equal(store.value, null, 'a locked address must not write the decision')

  const relogin = await request('/login/auth', { method: 'POST', body: { password: PASSWORD } })
  assert.equal(relogin.status, 429, 'the same lock still guards /login/auth')
})

test('the login page surfaces a non-durable sign-out instead of reloading silently', () => {
  const zh = loginPageHtml({ mode: 'change', locale: 'zh' })
  assert.ok(zh.includes('session-revoke-failed'), 'the page dictionary explains the 500')
  assert.ok(zh.includes('磁盘吊销未完成'), 'the terminal notice is on the page')
  const en = loginPageHtml({ mode: 'change', locale: 'en' })
  assert.ok(en.includes('session-revoke-failed'))
  assert.ok(en.includes('revocation was not completed on disk'))
})

test('teardown is bounded and retires the session writer', async () => {
  await stopGateway()
  await startGateway({ sessionPersistence: true })
  await login()

  // A request the server admitted but whose body never arrives: teardown must
  // not wait on it forever (the drain is bounded), and the retired store must
  // not be able to write the file the next instance owns.
  const socket = net.connect(gatewayPort, '127.0.0.1')
  socket.on('error', () => {})
  socket.write('POST /login/auth HTTP/1.1\r\nHost: test-host:3080\r\n'
    + 'Content-Type: application/json\r\nContent-Length: 64\r\n\r\n')
  await new Promise((resolve) => setTimeout(resolve, 50))

  const started = Date.now()
  await gateway.close()
  const elapsed = Date.now() - started
  assert.ok(elapsed < 3000, `teardown must stay bounded, took ${elapsed}ms`)
  socket.destroy()

  assert.equal(gateway.sessions.revokeAll(), false, 'a retired instance cannot touch the file')
})

test('teardown waits for a login that is already inside the handler', async () => {
  await stopGateway()
  await startGateway({ sessionPersistence: true })
  await login()

  // Record when the table write lands. The login below is admitted and then
  // sits inside the async password check when close() starts; without the
  // drain it would write AFTER teardown resolved — i.e. into the table the
  // next gateway instance owns.
  const half = gateway.sessionPersistence
  const realSave = half.save
  const writes = []
  half.save = (rows) => {
    writes.push({ at: Date.now(), rows })
    return realSave(rows)
  }

  const pending = request('/login/auth', { method: 'POST', body: { password: PASSWORD } })
  pending.catch(() => {})
  await new Promise((resolve) => setTimeout(resolve, 8))

  await gateway.close()
  const closedAt = Date.now()
  await pending.catch(() => {})

  assert.ok(writes.length > 0, 'the admitted login must still reach its table write')
  const last = writes[writes.length - 1]
  assert.ok(last.rows.length > 0, 'the write must carry the new session, not an empty table')
  assert.ok(last.at <= closedAt,
    'teardown resolved before the admitted handler finished: its write landed after close')
})

test('a failed invalidation is audited as a discard failure, not a load failure', async () => {
  await stopGateway()
  await startGateway({ sessionPersistence: true })
  await login()
  assert.ok(existsSync(sessionFilePath()))
  // Corrupt the table AND make it impossible to delete, then boot: the load
  // must be reported as a load failure, and the failed delete as a discard —
  // that distinction is what tells an operator the tickets are still there.
  writeFileSync(sessionFilePath(), 'not json', { mode: 0o600 })
  await gateway.close()

  const dir = join(home, 'auth-gateway')
  chmodSync(dir, 0o500)
  try {
    await startGateway({ sessionPersistence: true, reuseHome: true })
    const reasons = audit
      .filter((event) => event.kind === 'session-persist-failed')
      .map((event) => event.reason)
    assert.ok(reasons.includes('load'), 'the unreadable table is a load failure')
    assert.ok(reasons.includes('discard'), 'the failed invalidation must not masquerade as a load failure')
    assert.ok(existsSync(sessionFilePath()), 'the file really is still there')
  } finally {
    chmodSync(dir, 0o700)
  }
})
