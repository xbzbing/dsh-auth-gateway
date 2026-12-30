/**
 * Panel route tests for POST /login-api/cookie-name, through a real gateway.
 * A real rename must persist the override, revoke every session, expire both
 * cookie names and never resurrect tickets across a restart. A no-op must not.
 */

import { test, before, after, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LoginGateway, clearCarriedSessionTables } from '../lib/gateway.js'
import { setPassword } from '../lib/store.js'
import { createSessionPersistence, sessionFilePath } from '../lib/session-store.js'
import { _resetMasterKeyCache } from '../lib/otp-crypto.js'
import { enableOTP, getOTPSecret } from '../lib/otp-store.js'
import { generateTOTP } from '../lib/totp.js'

const PASSWORD = 'GoodPass1'
let upstream, upstreamPort, gateway, gatewayPort, home, audit, passwordReady

function memoryStore(initial = null) {
  let stored = initial
  return {
    read: async () => stored,
    write: async (state) => { stored = state },
    get value() { return stored },
  }
}

/** A persisted override state with a positive epoch. */
function override(name, generation = 1) {
  return { name, generation }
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

async function startGateway({ cookieName = 'dsh_auth', cookieNameOverride, store, sessionPersistence = false, reuseHome = false } = {}) {
  if (!reuseHome || home === undefined) home = mkdtempSync(join(tmpdir(), 'dsh-auth-gateway-cookie-name-'))
  process.env.DSH_HOME = home
  _resetMasterKeyCache()
  gateway = new LoginGateway({
    listenHost: '127.0.0.1', listenPort: 0, upstreamHost: '127.0.0.1', upstreamPort,
    cookieName, cookieNameOverride, cookieNameOverrideStore: store, sessionPersistence,
  })
  audit = []
  gateway.onAuthEvent = (event) => audit.push(event)
  gateway.restorePersistedSessions()
  await gateway.start()
  gatewayPort = gateway.address().port
  passwordReady = false
}

async function restartGateway(options = {}) {
  await gateway.close()
  clearCarriedSessionTables()
  await startGateway({ ...options, reuseHome: true })
}

async function stopGateway() {
  if (gateway !== undefined) await gateway.close()
  delete process.env.DSH_HOME
  if (home !== undefined) rmSync(home, { recursive: true, force: true })
  home = undefined
  gateway = undefined
}

function request(path, { method = 'GET', cookie, body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port: gatewayPort, path, method,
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
        status: res.statusCode, headers: res.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      }))
    })
    req.on('error', reject)
    if (body !== undefined) req.write(JSON.stringify(body))
    req.end()
  })
}

function cookieValue(headers, name = 'dsh_auth') {
  const raw = headers['set-cookie']
  if (raw === undefined) return undefined
  const list = Array.isArray(raw) ? raw : [raw]
  return list.find((c) => c.startsWith(`${name}=`))?.split(';')[0]
}

function setCookies(headers) {
  const raw = headers['set-cookie']
  return raw === undefined ? [] : (Array.isArray(raw) ? raw : [raw])
}

async function login(name = 'dsh_auth') {
  if (!passwordReady) {
    await setPassword(PASSWORD)
    passwordReady = true
  }
  const res = await request('/login/auth', { method: 'POST', body: { password: PASSWORD } })
  assert.equal(res.status, 200)
  return cookieValue(res.headers, name)
}

async function settings(cookie) {
  const res = await request('/login-api/settings', { cookie })
  return { res, cfg: res.status === 200 ? JSON.parse(res.body).config['dsh-auth-gateway'] : null }
}

/** Model the rename handler's commit point inside issue(): switch the name,
 * bump the generation and revoke every session before the login replies. */
function revokeOnIssue() {
  const original = gateway.sessions.issue.bind(gateway.sessions)
  let fired = false
  gateway.sessions.issue = (...args) => {
    const token = original(...args)
    if (!fired) {
      fired = true
      gateway.cookieName = 'panel_auth'
      gateway.cookieNameGeneration += 1
      gateway.sessions.revokeAll()
    }
    return token
  }
  return () => { gateway.sessions.issue = original }
}

before(async () => { await startUpstream() })
after(async () => {
  upstream.closeAllConnections()
  await new Promise((resolve) => upstream.close(resolve))
})
beforeEach(async () => { await startGateway({ store: memoryStore() }) })
afterEach(async () => { await stopGateway() })

test('settings report the effective cookie name, its source and deployment fallback', async () => {
  await stopGateway()
  const store = memoryStore(override('panel_auth'))
  await startGateway({ cookieName: 'deployment_auth', cookieNameOverride: store.value, store })
  const cookie = await login('panel_auth')
  const { cfg } = await settings(cookie)
  assert.equal(cfg.cookieName, 'panel_auth')
  assert.equal(cfg.cookieNameSource, 'panel')
  assert.equal(cfg.cookieNameDeployment, 'deployment_auth')
})

test('an invalid stored override falls back to the deployment name', async () => {
  await stopGateway()
  const store = memoryStore({ name: 'not a cookie', generation: 1 })
  await startGateway({ cookieName: 'deployment_auth', cookieNameOverride: store.value, store })
  const cookie = await login('deployment_auth')
  const { cfg } = await settings(cookie)
  assert.equal(cfg.cookieName, 'deployment_auth')
  assert.equal(cfg.cookieNameSource, 'deployment')
})

test('anonymous callers cannot change the cookie name', async () => {
  const res = await request('/login-api/cookie-name', { method: 'POST', body: { cookieName: 'new_auth' } })
  assert.equal(res.status, 401)
  assert.equal(JSON.parse(res.body).error, 'unauthenticated')
})

test('invalid names are rejected without a write, revocation or cookie header', async () => {
  const store = memoryStore()
  await stopGateway()
  await startGateway({ store })
  const cookie = await login()
  for (const bad of ['', 'a b', 'a;b', '__Host-x', '__secure-x', '__Http-x', 'x'.repeat(129), 42, null, undefined]) {
    const res = await request('/login-api/cookie-name', { method: 'POST', cookie, body: { cookieName: bad } })
    assert.equal(res.status, 400, `name ${String(bad)} must be rejected`)
    assert.equal(JSON.parse(res.body).error, 'invalid-cookie-name')
    assert.equal(res.headers['set-cookie'], undefined)
  }
  assert.equal(store.value, null)
  assert.equal((await request('/login-api/settings', { cookie })).status, 200, 'existing session stays valid')
  assert.ok(!audit.some((event) => event.kind === 'cookie-name-change'))
})

test('a real rename persists, revokes every session and expires both names', async () => {
  const store = memoryStore()
  await stopGateway()
  await startGateway({ store })
  const first = await login()
  const second = await login()
  const res = await request('/login-api/cookie-name', { method: 'POST', cookie: first, body: { cookieName: 'Gateway_Auth_3083' } })
  assert.equal(res.status, 200)
  const body = JSON.parse(res.body)
  assert.equal(body.ok, true)
  assert.equal(body.changed, true)
  assert.equal(body.cookieName, 'Gateway_Auth_3083')
  assert.equal(body.cookieNameSource, 'panel')
  assert.equal(body.cookieNameDeployment, 'dsh_auth')
  assert.deepEqual(store.value, override('Gateway_Auth_3083'), 'the override and its new epoch must be persisted')
  const cleared = setCookies(res.headers)
  assert.ok(cleared.some((c) => c.startsWith('dsh_auth=;') && c.includes('Max-Age=0')), 'old name must be cleared')
  assert.ok(cleared.some((c) => c.startsWith('Gateway_Auth_3083=;') && c.includes('Max-Age=0')), 'new name must be cleared')
  assert.ok(!cleared.some((c) => c.includes('Max-Age=2592000')), 'no session cookie may be issued')
  assert.equal((await request('/login-api/settings', { cookie: first })).status, 401)
  assert.equal((await request('/login-api/settings', { cookie: second })).status, 401, 'other devices are signed out too')
  assert.ok(audit.some((event) => event.kind === 'cookie-name-change' && event.reason === 'changed'))
  const fresh = await login('Gateway_Auth_3083')
  assert.ok(fresh?.startsWith('Gateway_Auth_3083='))
  assert.equal((await settings(fresh)).cfg.cookieName, 'Gateway_Auth_3083')
  assert.equal((await request('/login-api/session', { cookie: fresh })).status, 200)
})

test('saving the effective name is a no-op and keeps the current session', async () => {
  const store = memoryStore()
  await stopGateway()
  await startGateway({ store })
  const cookie = await login()
  const res = await request('/login-api/cookie-name', { method: 'POST', cookie, body: { cookieName: 'dsh_auth' } })
  assert.equal(res.status, 200)
  assert.equal(JSON.parse(res.body).changed, false)
  assert.equal(res.headers['set-cookie'], undefined)
  assert.equal(store.value, null, 'a no-op must not create an override')
  assert.equal((await settings(cookie)).res.status, 200)
  assert.ok(!audit.some((event) => event.kind === 'cookie-name-change'))
})

test('reset restores the deployment name, clears the override and revokes sessions', async () => {
  const store = memoryStore(override('panel_auth'))
  await stopGateway()
  await startGateway({ cookieName: 'deployment_auth', cookieNameOverride: store.value, store })
  const cookie = await login('panel_auth')
  const res = await request('/login-api/cookie-name', { method: 'POST', cookie, body: { reset: true } })
  assert.equal(res.status, 200)
  const body = JSON.parse(res.body)
  assert.equal(body.changed, true)
  assert.equal(body.cookieName, 'deployment_auth')
  assert.equal(body.cookieNameSource, 'deployment')
  assert.deepEqual(store.value, { name: null, generation: 2 }, 'reset keeps a new epoch while clearing the override')
  assert.equal((await request('/login-api/settings', { cookie })).status, 401)
  assert.equal(audit.filter((event) => event.kind === 'cookie-name-change').length, 1,
    'a real reset must produce one change event, not a duplicate override-cleared event')
  const cleared = setCookies(res.headers)
  assert.ok(cleared.some((c) => c.startsWith('panel_auth=;')))
  assert.ok(cleared.some((c) => c.startsWith('deployment_auth=;')))
  const fresh = await login('deployment_auth')
  assert.equal((await settings(fresh)).cfg.cookieNameSource, 'deployment')
})

test('reset without an override is a no-op', async () => {
  const cookie = await login()
  const res = await request('/login-api/cookie-name', { method: 'POST', cookie, body: { reset: true } })
  assert.equal(res.status, 200)
  assert.equal(JSON.parse(res.body).changed, false)
  assert.equal(res.headers['set-cookie'], undefined)
  assert.equal((await settings(cookie)).res.status, 200)
})

test('saving the deployment name while a different override is active clears the override', async () => {
  const store = memoryStore(override('panel_auth'))
  await stopGateway()
  await startGateway({ cookieName: 'deployment_auth', cookieNameOverride: store.value, store })
  const cookie = await login('panel_auth')
  const res = await request('/login-api/cookie-name', { method: 'POST', cookie, body: { cookieName: 'deployment_auth' } })
  assert.equal(res.status, 200)
  const body = JSON.parse(res.body)
  assert.equal(body.changed, true)
  assert.equal(body.cookieNameSource, 'deployment')
  assert.deepEqual(store.value, { name: null, generation: 2 })
})

test('the override survives a real gateway restart', async () => {
  const store = memoryStore()
  await stopGateway()
  await startGateway({ store })
  const cookie = await login()
  const res = await request('/login-api/cookie-name', { method: 'POST', cookie, body: { cookieName: 'panel_auth' } })
  assert.equal(res.status, 200)
  await restartGateway({ store, cookieNameOverride: store.value })
  assert.equal((await request('/login-api/settings', { cookie })).status, 401)
  const fresh = await login('panel_auth')
  const { cfg } = await settings(fresh)
  assert.equal(cfg.cookieName, 'panel_auth')
  assert.equal(cfg.cookieNameSource, 'panel')
})

test('a failing record write leaves the live name and sessions untouched', async () => {
  const store = { read: async () => null, write: async () => { throw new Error('write failed') } }
  await stopGateway()
  await startGateway({ store })
  const cookie = await login()
  const res = await request('/login-api/cookie-name', { method: 'POST', cookie, body: { cookieName: 'panel_auth' } })
  assert.equal(res.status, 500)
  assert.equal(JSON.parse(res.body).error, 'storage-failed')
  assert.equal(res.headers['set-cookie'], undefined)
  const { res: probe, cfg } = await settings(cookie)
  assert.equal(probe.status, 200)
  assert.equal(cfg.cookieName, 'dsh_auth')
  assert.equal(cfg.cookieNameSource, 'deployment')
  assert.ok(audit.some((event) => event.kind === 'cookie-name-change-failed' && event.reason === 'storage-failed'))
})

test('a failing record write during reset leaves the panel name active', async () => {
  const store = { read: async () => override('panel_auth'), write: async () => { throw new Error('write failed') } }
  await stopGateway()
  await startGateway({ cookieNameOverride: override('panel_auth'), store })
  const cookie = await login('panel_auth')
  const res = await request('/login-api/cookie-name', { method: 'POST', cookie, body: { reset: true } })
  assert.equal(res.status, 500)
  assert.equal(JSON.parse(res.body).error, 'storage-failed')
  const { res: probe, cfg } = await settings(cookie)
  assert.equal(probe.status, 200)
  assert.equal(cfg.cookieName, 'panel_auth')
  assert.equal(cfg.cookieNameSource, 'panel')
})

test('renaming with persistence on deletes the session file and old tickets do not return', async () => {
  const store = memoryStore()
  await stopGateway()
  await startGateway({ store, sessionPersistence: true })
  const cookie = await login()
  assert.ok(existsSync(sessionFilePath()))
  const res = await request('/login-api/cookie-name', { method: 'POST', cookie, body: { cookieName: 'panel_auth' } })
  assert.equal(res.status, 200)
  assert.equal(existsSync(sessionFilePath()), false, 'the persisted table must be gone after a rename')
  await restartGateway({ store, sessionPersistence: true, cookieNameOverride: store.value })
  const token = cookie.slice('dsh_auth='.length)
  assert.equal((await request('/login-api/settings', { cookie: `panel_auth=${token}` })).status, 401)
  const fresh = await login('panel_auth')
  assert.equal((await request('/login-api/settings', { cookie: fresh })).status, 200)
})

test('a non-durable revocation reports failure, still clears cookies and keeps the new name', async () => {
  const store = memoryStore()
  await stopGateway()
  await startGateway({ store })
  const cookie = await login()
  const original = gateway.sessions.revokeAll.bind(gateway.sessions)
  gateway.sessions.revokeAll = () => { original(); return false }
  const res = await request('/login-api/cookie-name', { method: 'POST', cookie, body: { cookieName: 'panel_auth' } })
  assert.equal(res.status, 500)
  const body = JSON.parse(res.body)
  assert.equal(body.error, 'session-revoke-failed')
  assert.equal(body.changed, true)
  assert.equal(body.cookieName, 'panel_auth')
  assert.deepEqual(store.value, override('panel_auth'))
  const cleared = setCookies(res.headers)
  assert.ok(cleared.some((c) => c.startsWith('dsh_auth=;')))
  assert.ok(cleared.some((c) => c.startsWith('panel_auth=;')))
  assert.equal((await request('/login-api/settings', { cookie })).status, 401)
  assert.ok(audit.some((event) => event.kind === 'cookie-name-change-failed' && event.reason === 'session-revoke-failed'))
  assert.equal((await request('/login-api/settings', { cookie: await login('panel_auth') })).status, 200)
})

test('a second rename while one is in flight is refused and does not write', async () => {
  let release
  const writes = []
  const store = {
    read: async () => null,
    write: async (state) => { writes.push(state); await new Promise((resolve) => { release = resolve }) },
  }
  await stopGateway()
  await startGateway({ store })
  const cookie = await login()
  const first = request('/login-api/cookie-name', { method: 'POST', cookie, body: { cookieName: 'panel_auth' } })
  while (release === undefined) await new Promise((resolve) => setImmediate(resolve))
  const second = await request('/login-api/cookie-name', { method: 'POST', cookie, body: { cookieName: 'other_auth' } })
  assert.equal(second.status, 409)
  assert.equal(JSON.parse(second.body).error, 'change-in-progress')
  release()
  assert.equal((await first).status, 200)
  assert.deepEqual(writes, [override('panel_auth')], 'the refused request must not reach the record store')
})

test('without a record store the panel reports storage unavailable and keeps sessions', async () => {
  await stopGateway()
  await startGateway({ store: undefined })
  const cookie = await login()
  const res = await request('/login-api/cookie-name', { method: 'POST', cookie, body: { cookieName: 'panel_auth' } })
  assert.equal(res.status, 400)
  assert.equal(JSON.parse(res.body).error, 'storage-unavailable')
  assert.equal((await settings(cookie)).res.status, 200)
})

test('an onboarding session cannot change the cookie name', async () => {
  const store = memoryStore()
  await stopGateway()
  await startGateway({ store })
  await setPassword(PASSWORD, { initial: true })
  const res = await request('/login/auth', { method: 'POST', body: { password: PASSWORD } })
  assert.equal(res.status, 200)
  const cookie = cookieValue(res.headers)
  const attempt = await request('/login-api/cookie-name', { method: 'POST', cookie, body: { cookieName: 'panel_auth' } })
  assert.equal(attempt.status, 401)
  assert.equal(JSON.parse(attempt.body).error, 'onboarding-required')
  assert.equal(store.value, null, 'the initial-password state must not write an override')
})

test('a crash after saving a new name cannot resurrect old tickets under it', async () => {
  const store = memoryStore()
  await stopGateway()
  await startGateway({ store, sessionPersistence: true })
  const cookie = await login()
  const token = cookie.slice('dsh_auth='.length)
  assert.ok(existsSync(sessionFilePath()))
  // Model the crash window: the override record is durable, but revokeAll
  // never ran, so sessions.json still carries the old table.
  await store.write(override('panel_auth'))
  await restartGateway({ store, sessionPersistence: true, cookieNameOverride: store.value })
  assert.equal(existsSync(sessionFilePath()), false, 'a cookie-name mismatch must discard the file')
  assert.equal((await request('/login-api/settings', { cookie: `panel_auth=${token}` })).status, 401,
    'the old token must not be accepted under the new cookie name')
  assert.equal((await request('/login-api/settings', { cookie })).status, 401)
  assert.ok(audit.some((event) => event.kind === 'session-persist-failed' && event.reason === 'load'))
})

test('a legacy session file without a cookie binding restores under the deployment name', async () => {
  const store = memoryStore()
  await stopGateway()
  await startGateway({ store, sessionPersistence: true })
  const cookie = await login()
  const token = cookie.slice('dsh_auth='.length)
  const legacy = createSessionPersistence()
  legacy.save([{ token, expiresAt: Date.now() + 60_000, otpVerified: false }], legacy.binding())
  assert.equal(legacy.load().length, 1)
  await restartGateway({ store, sessionPersistence: true })
  assert.equal((await request('/login-api/settings', { cookie })).status, 200,
    'an upgrade with an unchanged deployment name must keep existing sessions')
})

test('a legacy file is discarded when a panel override changes the cookie name', async () => {
  const store = memoryStore()
  await stopGateway()
  await startGateway({ store, sessionPersistence: true })
  const cookie = await login()
  const token = cookie.slice('dsh_auth='.length)
  const legacy = createSessionPersistence()
  legacy.save([{ token, expiresAt: Date.now() + 60_000, otpVerified: false }], legacy.binding())
  await store.write(override('panel_auth'))
  await restartGateway({ store, sessionPersistence: true, cookieNameOverride: store.value })
  assert.equal(existsSync(sessionFilePath()), false)
  assert.equal((await request('/login-api/settings', { cookie: `panel_auth=${token}` })).status, 401,
    'a legacy table must never survive a panel rename')
})

test('reset of a redundant override clears only the source and keeps sessions', async () => {
  const store = memoryStore(override('deployment_auth'))
  await stopGateway()
  await startGateway({ cookieName: 'deployment_auth', cookieNameOverride: store.value, store })
  const cookie = await login('deployment_auth')
  const res = await request('/login-api/cookie-name', { method: 'POST', cookie, body: { reset: true } })
  assert.equal(res.status, 200)
  const body = JSON.parse(res.body)
  assert.equal(body.changed, false)
  assert.equal(body.cookieName, 'deployment_auth')
  assert.equal(body.cookieNameSource, 'deployment')
  assert.equal(res.headers['set-cookie'], undefined)
  assert.deepEqual(store.value, { name: null, generation: 1 }, 'the override is cleared but the epoch is preserved')
  assert.equal((await settings(cookie)).res.status, 200, 'the effective name did not change, so sessions stay valid')
  assert.equal(audit.filter((event) => event.kind === 'cookie-name-change' && event.reason === 'override-cleared').length, 1)
})

test('an unreadable epoch refuses a rename instead of reusing an old one', async () => {
  const store = memoryStore({ name: null, generation: null })
  await stopGateway()
  await startGateway({ cookieName: 'deployment_auth', cookieNameOverride: store.value, store })
  const cookie = await login('deployment_auth')
  const res = await request('/login-api/cookie-name', { method: 'POST', cookie, body: { cookieName: 'panel_auth' } })
  assert.equal(res.status, 500)
  assert.equal(JSON.parse(res.body).error, 'epoch-unavailable')
  assert.equal(res.headers['set-cookie'], undefined)
  assert.deepEqual(store.value, { name: null, generation: null }, 'a failed epoch check must not overwrite the record')
  assert.equal((await settings(cookie)).res.status, 200)
  assert.ok(audit.some((event) => event.kind === 'cookie-name-change-failed' && event.reason === 'epoch-unavailable'))
})

test('a failed rename followed by reset cannot resurrect old tickets under the restored name', async () => {
  const store = memoryStore()
  await stopGateway()
  await startGateway({ store, sessionPersistence: true })
  const cookie = await login()
  const token = cookie.slice('dsh_auth='.length)
  const original = gateway.sessions.revokeAll
  // Model a revocation that neither clears memory nor touches the file: the
  // old A/gen0 table survives while the name goes A → B → A.
  gateway.sessions.revokeAll = () => false
  try {
    const rename = await request('/login-api/cookie-name', { method: 'POST', cookie, body: { cookieName: 'panel_auth' } })
    assert.equal(rename.status, 500)
    assert.deepEqual(store.value, { name: 'panel_auth', generation: 1 })
    assert.ok(existsSync(sessionFilePath()), 'the failed revocation left the old table on disk')
    const reset = await request('/login-api/cookie-name', { method: 'POST', cookie: `panel_auth=${token}`, body: { reset: true } })
    assert.equal(reset.status, 500)
    assert.deepEqual(store.value, { name: null, generation: 2 })
    assert.ok(existsSync(sessionFilePath()), 'the failed reset left the old table on disk too')
  } finally {
    gateway.sessions.revokeAll = original
  }
  await restartGateway({ store, sessionPersistence: true, cookieNameOverride: store.value })
  assert.equal(existsSync(sessionFilePath()), false, 'generation 2 must reject the generation-0 file')
  assert.equal((await request('/login-api/settings', { cookie })).status, 401)
  assert.ok(audit.some((event) => event.kind === 'session-persist-failed' && event.reason === 'load'))
})

test('a legacy file is discarded after a reset back to the deployment name', async () => {
  const store = memoryStore({ name: null, generation: 1 })
  await stopGateway()
  await startGateway({ cookieName: 'dsh_auth', cookieNameOverride: store.value, store, sessionPersistence: true })
  const cookie = await login('dsh_auth')
  const token = cookie.slice('dsh_auth='.length)
  const legacy = createSessionPersistence()
  legacy.save([{ token, expiresAt: Date.now() + 60_000, otpVerified: false }], legacy.binding())
  await restartGateway({ store, sessionPersistence: true, cookieNameOverride: store.value })
  assert.equal(existsSync(sessionFilePath()), false, 'generation 1 must reject a generation-less legacy table')
  assert.equal((await request('/login-api/settings', { cookie })).status, 401)
})

test('an unreadable epoch never persists sessions until the record is repaired', async () => {
  const store = memoryStore({ name: null, generation: null })
  await stopGateway()
  await startGateway({ cookieName: 'dsh_auth', cookieNameOverride: store.value, store, sessionPersistence: true })
  const cookie = await login('dsh_auth')
  assert.equal(existsSync(sessionFilePath()), false, 'nothing may be written under an unknown epoch')
  await restartGateway({ store, sessionPersistence: true, cookieNameOverride: store.value })
  assert.equal((await request('/login-api/settings', { cookie })).status, 401)
})

test('a cookie-name change that revokes a login before its reply returns login-interrupted', async () => {
  const store = memoryStore()
  await stopGateway()
  await startGateway({ store })
  await setPassword(PASSWORD)
  const page = await request('/login')
  assert.ok(page.body.includes('"login-interrupted":'), 'the login page must carry the retry message')
  const restore = revokeOnIssue()
  try {
    const res = await request('/login/auth', { method: 'POST', body: { password: PASSWORD } })
    assert.equal(res.status, 409)
    assert.equal(JSON.parse(res.body).error, 'login-interrupted')
    assert.equal(res.headers['set-cookie'], undefined, 'no dead token may be issued')
    assert.ok(!audit.some((event) => event.kind === 'login-success'))
    assert.ok(audit.some((event) => event.kind === 'login-failed' && event.reason === 'session-revoked'))
  } finally {
    restore()
  }
})

test('the OTP login branch refuses a token revoked before its reply', async () => {
  const store = memoryStore()
  await stopGateway()
  await startGateway({ store })
  await setPassword(PASSWORD)
  await enableOTP({ backupCodeCount: 0 })
  const restore = revokeOnIssue()
  try {
    const otp = generateTOTP(getOTPSecret(), { timestamp: Date.now() + 30_000 })
    const res = await request('/login/auth', { method: 'POST', body: { password: PASSWORD, otp } })
    assert.equal(res.status, 409)
    assert.equal(JSON.parse(res.body).error, 'login-interrupted')
    assert.equal(res.headers['set-cookie'], undefined)
    assert.ok(!audit.some((event) => event.kind === 'login-success'))
    assert.ok(audit.some((event) => event.kind === 'login-failed' && event.reason === 'session-revoked'))
  } finally {
    restore()
  }
})
