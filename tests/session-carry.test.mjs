/**
 * Same-process re-apply carry-over for the session table.
 *
 * A profile patch rewrite (every settings-panel save performs one) makes dsh
 * re-apply this plugin: the old LoginGateway closes and a new one is built
 * in the SAME process. Signed-in users must not be logged out by it — with
 * persistence OFF (the default) the in-process carry is the only carrier.
 *
 * What must hold:
 *   - re-applying the gateway in this process keeps live sessions alive
 *     WITHOUT any file on disk (persistence stays off, audited as
 *     `session-carry-restore`);
 *   - a revoked (logged-out) session is never carried;
 *   - a fresh process (carry map cleared) with persistence off still signs
 *     everyone out — the sealed file remains the only cross-process carrier;
 *   - carry never crosses deployments (different $DSH_HOME);
 *   - with persistence ON the carried table and the boot restore cooperate.
 */

import { test, before, after, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdtempSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LoginGateway, clearCarriedSessionTables } from '../lib/gateway.js'
import { SessionStore, Session } from '../lib/auth.js'
import { setPassword } from '../lib/store.js'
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

async function startGateway({ sessionPersistence = false, reuseHome = false } = {}) {
  // A re-apply keeps $DSH_HOME — that is also the carry-over identity. Only a
  // fresh deployment (or the teardown) gets a new temp home.
  if (!reuseHome || home === undefined) {
    home = mkdtempSync(join(tmpdir(), 'dsh-auth-gateway-carry-'))
  }
  process.env.DSH_HOME = home
  _resetMasterKeyCache()
  gateway = new LoginGateway({
    listenHost: '127.0.0.1',
    listenPort: 0,
    upstreamHost: '127.0.0.1',
    upstreamPort,
    sessionPersistence,
  })
  audit = []
  gateway.onAuthEvent = (event) => audit.push(event)
  // Same contract as index.js: restore before the listener starts.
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
  assert.equal(after.status, 200, 'a settings save must not sign anyone out')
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

test('carry never crosses deployments (different $DSH_HOME)', async () => {
  const cookie = await login()
  await gateway.close()
  await startGateway() // a fresh home = a different deployment identity

  assert.equal((await request('/api/whatever', { method: 'POST', body: {}, cookie })).status, 401,
    'a different home must not adopt another deployment\u2019s sessions')
})

test('with persistence on, the carried table and the boot restore cooperate', async () => {
  await stopGateway()
  await startGateway({ sessionPersistence: true })
  const cookie = await login()
  assert.ok(existsSync(sessionFilePath()), 'ON writes the live table')

  await reapplyGateway({ sessionPersistence: true })

  assert.equal((await request('/api/whatever', { method: 'POST', body: {}, cookie })).status, 200)
  assert.ok(existsSync(sessionFilePath()), 'the new instance keeps writing through')
  assert.ok(audit.some((e) => e.kind === 'session-carry-restore'), 'carried first')
  assert.ok(audit.some((e) => e.kind === 'session-persistence-restore'), 'file restore still runs')
})

test('loadCarried drops expired rows', () => {
  const fresh = new Session(Date.now() + 60_000)
  const dead = new Session(Date.now() - 1)
  const store = new SessionStore()
  store.loadCarried(new Map([['live', fresh], ['dead', dead]]))
  assert.equal(store.sessions.has('live'), true)
  assert.equal(store.sessions.has('dead'), false)
})
