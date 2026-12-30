/**
 * Same-process re-apply carry-over for the session table.
 *
 * When dsh re-applies the plugin, the old LoginGateway closes and a new one
 * is built in the SAME process. With persistence OFF (the default), a valid
 * in-process hand-off is the only way to preserve the live sessions.
 *
 * What must hold:
 *   - re-applying the gateway in this process keeps live sessions alive
 *     WITHOUT any file on disk (persistence stays off, audited as
 *     `session-carry-restore`);
 *   - a revoked (logged-out) session is never carried;
 *   - a fresh process (carry map cleared) with persistence off still signs
 *     everyone out — the sealed file remains the only cross-process carrier;
 *   - a hand-off is bound to the deployment and its current credentials;
 *   - with persistence ON a valid hand-off replaces the file without loading it.
 */

import { test, before, after, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdtempSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LoginGateway, clearCarriedSessionTables } from '../lib/gateway.js'
import { SessionStore, Session } from '../lib/auth.js'
import { passwordFilePath, setPassword } from '../lib/store.js'
import { enableOTP, otpFilePath } from '../lib/otp-store.js'
import { sessionFilePath } from '../lib/session-store.js'
import { _resetMasterKeyCache } from '../lib/otp-crypto.js'

const PASSWORD = 'GoodPass1'

let upstream, upstreamPort, gateway, gatewayPort, home, audit

function startUpstream() {
  upstream = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ ok: true, url: req.url }))
  })
  return new Promise((resolve) => {
    upstream.listen(0, '127.0.0.1', () => { upstreamPort = upstream.address().port; resolve() })
  })
}

async function startGateway({ sessionPersistence = false, reuseHome = false, basePath, cookieName, cookieNameOverride, homePath, beforeRestore } = {}) {
  // A re-apply keeps $DSH_HOME — that is also the carry-over identity. Only a
  // fresh deployment (or the teardown) gets a new temp home.
  if (!reuseHome || home === undefined) {
    home = mkdtempSync(join(tmpdir(), 'dsh-auth-gateway-carry-'))
  }
  process.env.DSH_HOME = homePath ?? home
  _resetMasterKeyCache()
  gateway = new LoginGateway({
    listenHost: '127.0.0.1',
    listenPort: 0,
    upstreamHost: '127.0.0.1',
    upstreamPort,
    sessionPersistence,
    basePath,
    cookieName,
    cookieNameOverride,
  })
  audit = []
  gateway.onAuthEvent = (event) => audit.push(event)
  // Same contract as index.js: restore before the listener starts.
  beforeRestore?.(gateway)
  gateway.restorePersistedSessions()
  await gateway.start()
  gatewayPort = gateway.address().port
}

/** Close the listener and bring a new gateway up on the SAME home — the
 *  in-process re-apply this feature exists for. */
async function reapplyGateway(options = {}) {
  await gateway.close()
  await startGateway({ ...options, reuseHome: true })
}

async function stopGateway() {
  await gateway.close()
  delete process.env.DSH_HOME
  rmSync(home, { recursive: true, force: true })
  home = undefined
}

function request(path, { method = 'GET', cookie, body } = {}) {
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
beforeEach(async () => {
  clearCarriedSessionTables()
  await startGateway()
})
afterEach(async () => { await stopGateway() })

test('a same-process re-apply keeps sessions with persistence off', async () => {
  const cookie = await login()
  assert.equal((await request('/api/whatever', { method: 'POST', body: {}, cookie })).status, 200)
  assert.equal(existsSync(sessionFilePath()), false, 'persistence is off: no ticket file')

  await reapplyGateway()

  const after = await request('/api/whatever', { method: 'POST', body: {}, cookie })
  assert.equal(after.status, 200, 'a valid re-apply preserves the session')
  assert.equal(existsSync(sessionFilePath()), false, 'the carry must not write anything to disk')
  const carried = audit.filter((e) => e.kind === 'session-carry-restore')
  assert.equal(carried.length, 1, 'the carry is audited exactly once')
  assert.equal(carried[0].reason, '1', 'the audit line reports the adopted row count')
})

test('a session revoked before the re-apply never comes back', async () => {
  const cookieA = await login()
  const other = await request('/login/auth', { method: 'POST', body: { password: PASSWORD } })
  const cookieB = cookieValue(other.headers)

  const out = await request('/login/logout', { method: 'POST', cookie: cookieA })
  assert.equal(out.status, 200)

  await reapplyGateway()

  assert.equal((await request('/api/whatever', { method: 'POST', body: {}, cookie: cookieA })).status, 401,
    'a logged-out token is not carried')
  assert.equal((await request('/api/whatever', { method: 'POST', body: {}, cookie: cookieB })).status, 200,
    'the other session is carried')
})

test('a fresh process with persistence off still signs everyone out', async () => {
  const cookie = await login()

  await gateway.close()
  clearCarriedSessionTables() // simulate the module scope of a NEW process
  await startGateway({ reuseHome: true })

  assert.equal((await request('/api/whatever', { method: 'POST', body: {}, cookie })).status, 401,
    'off stays off across process boundaries: no ticket, no session')
  assert.equal(audit.some((e) => e.kind === 'session-carry-restore'), false)
})

test('carry never crosses deployments (different $DSH_HOME)', async (t) => {
  const cookie = await login()
  const firstHome = home
  t.after(() => rmSync(firstHome, { recursive: true, force: true }))
  await gateway.close()
  await startGateway() // a fresh home = a different deployment identity

  assert.equal((await request('/api/whatever', { method: 'POST', body: {}, cookie })).status, 401,
    'a different home must not adopt another deployment\u2019s sessions')
})

for (const options of [{ basePath: '/other' }, { cookieName: 'other_auth' }]) {
  test(`changing ${Object.keys(options)[0]} consumes the previous hand-off`, async () => {
    await login()
    await reapplyGateway(options)
    assert.equal(gateway.sessions.sessions.size, 0)
    await reapplyGateway()
    assert.equal(gateway.sessions.sessions.size, 0, 'switching back must not recover an older table')
  })
}

test('a cookie-name generation change consumes the previous hand-off', async () => {
  const cookie = await login()
  await reapplyGateway({ cookieNameOverride: { name: null, generation: 1 } })
  assert.equal(gateway.sessions.sessions.size, 0)
  assert.equal(audit.some((event) => event.kind === 'session-carry-restore'), false)
  assert.equal((await request('/api/whatever', { method: 'POST', body: {}, cookie })).status, 401,
    'a different cookie-name generation must not adopt the old session table')
})

test('equivalent home path spellings identify the same deployment', async () => {
  const cookie = await login()
  await reapplyGateway({ homePath: `${home}/.` })
  assert.ok(gateway.sessions.isValid(cookie.slice('dsh_auth='.length)))
})

test('a five-second hand-off expires independently of session expiry', async (t) => {
  const cookie = await login()
  const token = cookie.slice('dsh_auth='.length)
  const now = Date.now()
  const expiresAt = gateway.sessions.sessions.get(token).expiresAt
  let elapsed = 0
  t.mock.method(Date, 'now', () => now + elapsed)
  await gateway.close()
  elapsed = 5001
  assert.ok(expiresAt > Date.now(), 'the session itself is not expired')
  await startGateway({ reuseHome: true })
  assert.equal(gateway.sessions.isValid(token), false, 'the hand-off is expired')
})

const credentialChanges = [
  ['initial password', () => setPassword(PASSWORD, { initial: true }), true],
  ['missing password', () => rmSync(passwordFilePath()), true],
  ['changed password record', () => setPassword(PASSWORD)],
  ['new OTP binding', () => enableOTP({ backupCodeCount: 0 })],
  ['malformed password record', () => writeFileSync(passwordFilePath(), '{'), true],
  ['malformed OTP record', () => writeFileSync(otpFilePath(), '{', { mode: 0o600 }), true],
]

for (const [state, change, repairBeforeRestore] of credentialChanges) {
  for (const phase of ['capture', 'restore']) {
    test(`hand-off rejects ${state} at ${phase}`, async () => {
      await login()
      assert.equal(gateway.sessions.sessions.size, 1)
      const originalPassword = readFileSync(passwordFilePath())
      try {
        if (phase === 'capture') await change()
        await gateway.close()
        if (phase === 'restore') await change()
        else if (repairBeforeRestore) {
          writeFileSync(passwordFilePath(), originalPassword, { mode: 0o600 })
          rmSync(otpFilePath(), { force: true })
        }
        await startGateway({ reuseHome: true })
        assert.equal(gateway.sessions.sessions.size, 0)
      } finally {
        rmSync(passwordFilePath(), { force: true })
        rmSync(otpFilePath(), { force: true })
      }
    })
  }
}

test('a new session table after password rotation can be carried', async () => {
  const oldCookie = await login()
  const newPassword = `${PASSWORD}-new`
  const changed = await request('/login/change', {
    method: 'POST', cookie: oldCookie, body: { oldPassword: PASSWORD, newPassword },
  })
  assert.equal(changed.status, 200)
  const signedIn = await request('/login/auth', { method: 'POST', body: { password: newPassword } })
  assert.equal(signedIn.status, 200)
  const newToken = cookieValue(signedIn.headers).slice('dsh_auth='.length)
  await reapplyGateway()
  assert.ok(gateway.sessions.isValid(newToken))
  assert.equal(gateway.sessions.sessions.size, 1)
})

test('an OFF → ON re-apply persists the live table before the next mutation', async () => {
  const cookie = await login()
  assert.equal(existsSync(sessionFilePath()), false)
  await reapplyGateway({ sessionPersistence: true })
  assert.ok(existsSync(sessionFilePath()))
  assert.ok(audit.some((event) => event.kind === 'session-carry-restore'))
  assert.ok(!audit.some((event) => event.kind === 'session-persistence-restore'))

  await gateway.close()
  clearCarriedSessionTables()
  await startGateway({ sessionPersistence: true, reuseHome: true })
  assert.ok(audit.some((event) => event.kind === 'session-persistence-restore'))
  assert.equal((await request('/api/whatever', { method: 'POST', body: {}, cookie })).status, 200)
})

test('an empty live hand-off discards an outdated disk table without loading it', async (t) => {
  await setPassword(PASSWORD)
  const oldTable = new SessionStore({ persistence: gateway.sessionPersistence })
  oldTable.issue()
  assert.ok(existsSync(sessionFilePath()))
  assert.equal(gateway.sessions.sessions.size, 0)

  let diskLoad
  await reapplyGateway({
    sessionPersistence: true,
    beforeRestore: (next) => { diskLoad = t.mock.method(next.sessionPersistence, 'load') },
  })
  assert.equal(diskLoad.mock.callCount(), 0)
  assert.equal(gateway.sessions.sessions.size, 0)
  assert.equal(existsSync(sessionFilePath()), false, 'the next cold boot must also see an empty table')
})

test('loadCarried drops expired rows', () => {
  const fresh = new Session(Date.now() + 60_000)
  const dead = new Session(Date.now() - 1)
  const store = new SessionStore()
  store.loadCarried(new Map([['live', fresh], ['dead', dead]]))
  assert.equal(store.sessions.has('live'), true)
  assert.equal(store.sessions.has('dead'), false)
})
