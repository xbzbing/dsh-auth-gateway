/**
 * Panel route tests for the trusted-proxy rules
 * (POST /login-api/trusted-proxies), through a real gateway over HTTP.
 *
 * What must hold:
 *   - the rule list decides whether a forwarding header may be believed (it
 *     feeds the audit IP, the lockout key and the OTP window key), so it is a
 *     security-state change: fully verified session, FRESH password check,
 *     shared per-address lockout accounting, every attempt audited, the
 *     password never echoed;
 *   - the list is validated BEFORE anything is written (address / CIDR /
 *     `loopback`, bounded) and persisted through the credential-record store
 *     BEFORE the live list changes;
 *   - a save equal to the deployment config clears the override instead of
 *     pinning a duplicate; reset returns to the deployment rules;
 *   - the effective list reaches source resolution IMMEDIATELY (no restart),
 *     and a cold boot restores it from the record.
 */

import { test, before, after, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LoginGateway } from '../lib/gateway.js'
import { setPassword } from '../lib/store.js'
import { enableOTP } from '../lib/otp-store.js'
import { _resetMasterKeyCache } from '../lib/otp-crypto.js'

const PASSWORD = 'GoodPass1'

let upstream, upstreamPort, gateway, gatewayPort, home, audit

/** In-memory stand-in for the plugin's credential-record store (index.js). */
function memoryStore(initial = null) {
  let stored = initial
  return {
    read: async () => stored,
    write: async (rules) => { stored = rules },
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

async function startGateway({
  trustedProxies = [], trustedProxiesOverride = null, trustedProxiesOverrideStore, reuseHome = false,
} = {}) {
  // A restart must keep $DSH_HOME (the credential record lives there in the
  // plugin; here it only keeps the password we set). Fresh temp home otherwise.
  if (!reuseHome || home === undefined) {
    home = mkdtempSync(join(tmpdir(), 'dsh-auth-gateway-proxy-'))
  }
  process.env.DSH_HOME = home
  _resetMasterKeyCache()
  gateway = new LoginGateway({
    listenHost: '127.0.0.1',
    listenPort: 0,
    upstreamHost: '127.0.0.1',
    upstreamPort,
    trustedProxies,
    trustedProxiesOverride,
    trustedProxiesOverrideStore,
  })
  audit = []
  gateway.onAuthEvent = (event) => audit.push(event)
  await gateway.start()
  gatewayPort = gateway.address().port
}

/** Simulate a cold boot: keep $DSH_HOME and the record contents. */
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

/** POST the editor; returns the parsed response. */
function save(cookie, body) {
  return request('/login-api/trusted-proxies', { method: 'POST', cookie, body })
}


test('a stale record survives a failed startup read — reset must still clear the disk', async () => {
  // Review Required 1: read() degrades to null when the credential service
  // fails, while an old override may still sit on disk. Memory then says "no
  // override", so a reset that trusted memory would answer 200, skip clear(),
  // and resurrect the old rules at the next boot.
  let disk = ['10.0.0.0/8'] // what a previous panel save left behind
  const store = {
    read: async () => null, // the startup read failed
    write: async (rules) => { disk = rules },
    clear: async () => { disk = null },
    get diskValue() { return disk },
  }
  await stopGateway()
  await startGateway({ trustedProxiesOverrideStore: store })
  const cookie = await login()

  // The panel reports the deployment config (it cannot see the stale record).
  const before = await request('/login-api/settings', { cookie })
  assert.equal(JSON.parse(before.body).config['dsh-auth-gateway'].trustedProxiesSource, 'deployment')

  // Reset must clear the disk UNCONDITIONALLY — memory cannot prove it is clean.
  const reset = await save(cookie, { reset: true, password: PASSWORD })
  assert.equal(reset.status, 200)
  assert.equal(store.diskValue, null, 'reset must clear a stale record memory cannot see')

  // Same for saving exactly the deployment rules.
  disk = ['10.0.0.0/8']
  const redeploy = await save(cookie, { proxies: [], password: PASSWORD })
  assert.equal(redeploy.status, 200)
  assert.equal(store.diskValue, null, 'saving the deployment rules must clear a stale record too')
})

test('concurrent writes are serialized: the second is refused with change-in-progress', async () => {
  // Review Required 1: without a guard, B answers from memory while A is
  // still awaiting its record write — "already restored" for a state the
  // disk does not hold yet.
  let disk = null
  let markWrite
  const writeStarted = new Promise((resolve) => { markWrite = resolve })
  let releaseWrite
  const gate = new Promise((resolve) => { releaseWrite = resolve })
  const store = {
    read: async () => null,
    write: async (rules) => { markWrite(); await gate; disk = rules },
    clear: async () => { disk = null },
    get diskValue() { return disk },
  }
  await stopGateway()
  await startGateway({ trustedProxiesOverrideStore: store })
  const cookie = await login()

  const first = save(cookie, { proxies: ['127.0.0.1'], password: PASSWORD })
  await writeStarted // the first write is now in flight
  const second = await save(cookie, { proxies: ['loopback'], password: PASSWORD })
  assert.equal(second.status, 409)
  assert.equal(JSON.parse(second.body).error, 'change-in-progress')
  assert.ok(audit.some((e) => e.kind === 'trusted-proxies-change-failed' && e.reason === 'change-in-progress'))

  releaseWrite()
  const firstRes = await first
  assert.equal(firstRes.status, 200)
  // One winner, one refusal, and the record matches the live list.
  assert.deepEqual(store.diskValue, ['127.0.0.1'])
  assert.deepEqual(gateway.trustedProxies, ['127.0.0.1'])
})

test('an uncompressed IPv4-mapped rule is normalized once and never re-rejected', async () => {
  // Review Required 2: canonIp used to leave this spelling half-canonical, so
  // the panel write re-normalized it into a rule its own validator refused
  // (500 storage-failed) and the plugin could fail to start after a config that validated.
  const store = memoryStore()
  await stopGateway()
  await startGateway({ trustedProxiesOverrideStore: store })
  const cookie = await login()

  const res = await save(cookie, { proxies: ['0:0:0:0:0:ffff:7f00:1'], password: PASSWORD })
  assert.equal(res.status, 200, 'the schema accepted it, so the panel write must not fail')
  const body = JSON.parse(res.body)
  assert.deepEqual(body.trustedProxies, ['127.0.0.1'])
  assert.deepEqual(store.value, ['127.0.0.1'], 'the record holds the canonical rule')

  // What index.js does on the next read: re-normalizing must be a fixed point.
  const again = await request('/login-api/settings', { cookie })
  assert.deepEqual(JSON.parse(again.body).config['dsh-auth-gateway'].trustedProxies, ['127.0.0.1'])
})

test('saving the deployment rules clears the override even when the deployment list is non-empty', async () => {
  const store = memoryStore()
  await stopGateway()
  await startGateway({ trustedProxies: ['10.0.0.0/8'], trustedProxiesOverrideStore: store })
  const cookie = await login()
  await save(cookie, { proxies: ['127.0.0.1'], password: PASSWORD })
  assert.equal(store.value.length, 1)

  const res = await save(cookie, { proxies: ['10.0.0.0/8'], password: PASSWORD })
  assert.equal(res.status, 200)
  const body = JSON.parse(res.body)
  assert.equal(body.trustedProxiesSource, 'deployment')
  assert.deepEqual(body.trustedProxies, ['10.0.0.0/8'])
  assert.equal(store.value, null, 'the duplicate override is cleared, not pinned')
  assert.deepEqual(gateway.trustedProxies, ['10.0.0.0/8'])
})

test('a session that still owes its 2FA check cannot rewrite the trust list', async () => {
  // Login happened while 2FA was off; OTP was enabled afterwards, so the
  // session exists but is not OTP-verified. Every security-state write is
  // gated on a FULLY verified session (#verifiedTokenOr401).
  await setPassword(PASSWORD)
  const res = await request('/login/auth', { method: 'POST', body: { password: PASSWORD } })
  assert.equal(res.status, 200)
  const cookie = cookieValue(res.headers)
  await enableOTP()

  const refused = await save(cookie, { proxies: ['127.0.0.1'], password: PASSWORD })
  assert.equal(refused.status, 401)
  assert.equal(JSON.parse(refused.body).error, 'otp-required')
  assert.equal(store0(), null, 'nothing was written')
  assert.deepEqual(gateway.trustedProxies, [], 'and nothing changed live')

  // The settings read is gated the same way — no half-authenticated peek.
  const settings = await request('/login-api/settings', { cookie })
  assert.equal(settings.status, 401)
})

test('settings expose the designated forwarding header for the card', async () => {
  const cookie = await login()
  const res = await request('/login-api/settings', { cookie })
  const cfg = JSON.parse(res.body).config['dsh-auth-gateway']
  assert.equal(cfg.trustedProxyHeader, 'x-forwarded-for', 'the default designation')
})

/** The beforeEach store, reachable for assertions in tests that build their own. */
let lastStore = null
function store0() { return lastStore === null ? null : lastStore.value }

before(async () => { await startUpstream() })
after(async () => {
  upstream.closeAllConnections()
  await new Promise((resolve) => upstream.close(resolve))
})
beforeEach(async () => {
  lastStore = memoryStore()
  await startGateway({ trustedProxiesOverrideStore: lastStore })
})
afterEach(async () => { await stopGateway() })

test('settings report the effective rules, their source and the socket peer', async () => {
  const cookie = await login()
  const res = await request('/login-api/settings', { cookie })
  const cfg = JSON.parse(res.body).config['dsh-auth-gateway']
  assert.deepEqual(cfg.trustedProxies, [], 'no rules by default')
  assert.equal(cfg.trustedProxiesSource, 'deployment')
  // The address the admin needs and cannot look up anywhere else: this
  // request's socket peer (canonically spelled, so it can be added as-is).
  assert.equal(cfg.trustedProxiesPeer, '127.0.0.1')
})

test('the write requires a fully verified session', async () => {
  await login()
  const anon = await request('/login-api/trusted-proxies', {
    method: 'POST', body: { proxies: ['127.0.0.1'], password: PASSWORD },
  })
  assert.equal(anon.status, 401)
  assert.equal(JSON.parse(anon.body).error, 'unauthenticated')
})

test('an onboarding session may not rewrite the trust list', async () => {
  await setPassword('Init1al!pw', { initial: true })
  const res = await request('/login/auth', { method: 'POST', body: { password: 'Init1al!pw' } })
  const cookie = cookieValue(res.headers)
  const refused = await save(cookie, { proxies: ['127.0.0.1'], password: 'Init1al!pw' })
  assert.equal(refused.status, 401)
  assert.equal(JSON.parse(refused.body).error, 'onboarding-required')
})

test('the write requires the CURRENT password and audits the failure', async () => {
  const store = memoryStore()
  await stopGateway()
  await startGateway({ trustedProxiesOverrideStore: store })
  const cookie = await login()
  const wrong = await save(cookie, { proxies: ['127.0.0.1'], password: 'not-the-password' })
  assert.equal(wrong.status, 401)
  assert.equal(JSON.parse(wrong.body).error, 'invalid-password')
  assert.ok(!wrong.body.includes('not-the-password'), 'the password must never be echoed')
  assert.ok(audit.some((e) => e.kind === 'trusted-proxies-change-failed' && e.reason === 'invalid-password'))
  assert.equal(store.value, null, 'a refused write touches nothing')
  assert.deepEqual(gateway.trustedProxies, [], 'and changes nothing live')
})

test('malformed payloads are rejected, never coerced', async () => {
  const cookie = await login()
  for (const body of [
    { password: PASSWORD },                      // missing `proxies` is not "clear all"
    { proxies: [], password: '' },               // empty password
    { proxies: ['127.0.0.1'] },                  // missing password
    { reset: 'true', password: PASSWORD },       // lookalike reset, then no proxies
    { reset: true },                             // missing password
  ]) {
    const res = await save(cookie, body)
    assert.equal(res.status, 400, `payload ${JSON.stringify(body)} must be refused`)
    assert.equal(JSON.parse(res.body).error, 'bad-payload')
  }
})

test('invalid rules are refused before anything is written', async () => {
  const store = memoryStore()
  await stopGateway()
  await startGateway({ trustedProxiesOverrideStore: store })
  const cookie = await login()
  for (const proxies of [['localhost'], ['10.0.0.0/33'], ['172.20.0.0/16/8'], 42, ['']]) {
    const res = await save(cookie, { proxies, password: PASSWORD })
    assert.equal(res.status, 400, `${JSON.stringify(proxies)} must be refused`)
    assert.equal(JSON.parse(res.body).error, 'invalid-rule')
  }
  assert.ok(audit.some((e) => e.kind === 'trusted-proxies-change-failed' && e.reason === 'invalid-rule'))
  assert.equal(store.value, null)
  assert.deepEqual(gateway.trustedProxies, [])
})

test('saving rules persists them, applies them live and audits the list', async () => {
  const store = memoryStore()
  await stopGateway()
  await startGateway({ trustedProxiesOverrideStore: store })
  const cookie = await login()

  const res = await save(cookie, { proxies: ['172.20.0.0/16', '127.0.0.1'], password: PASSWORD })
  assert.equal(res.status, 200)
  const body = JSON.parse(res.body)
  assert.deepEqual(body.trustedProxies, ['172.20.0.0/16', '127.0.0.1'])
  assert.equal(body.trustedProxiesSource, 'panel')
  assert.deepEqual(store.value, ['172.20.0.0/16', '127.0.0.1'], 'the record must be written')
  assert.deepEqual(gateway.trustedProxies, ['172.20.0.0/16', '127.0.0.1'], 'the live list must change with no restart')
  const change = audit.find((e) => e.kind === 'trusted-proxies-change')
  assert.ok(change !== undefined && change.reason.includes('172.20.0.0/16'), 'the audit reason carries the applied rules')

  // Live effect: source resolution now honours the forwarded chain, so the
  // lockout and the audit see the CLIENT address behind the trusted peer.
  const failed = await request('/login/auth', {
    method: 'POST', body: { password: 'wrong' }, headers: { 'x-forwarded-for': '203.0.113.7' },
  })
  assert.equal(failed.status, 401)
  assert.equal(audit.at(-1).ip, '203.0.113.7', 'the forwarded client address is the source now')
})

test('reset returns to the deployment rules and stops honouring the header', async () => {
  const store = memoryStore()
  await stopGateway()
  await startGateway({ trustedProxiesOverrideStore: store })
  const cookie = await login()
  await save(cookie, { proxies: ['127.0.0.1'], password: PASSWORD })

  const res = await save(cookie, { reset: true, password: PASSWORD })
  assert.equal(res.status, 200)
  const body = JSON.parse(res.body)
  assert.deepEqual(body.trustedProxies, [])
  assert.equal(body.trustedProxiesSource, 'deployment')
  assert.equal(store.value, null, 'the override record is deleted')
  assert.deepEqual(gateway.trustedProxies, [], 'and the live list falls back to the deployment value')
  assert.ok(audit.some((e) => e.kind === 'trusted-proxies-change' && e.reason === 'override-cleared'))

  // Back to the anti-spoofing default: the header is ignored again.
  const failed = await request('/login/auth', {
    method: 'POST', body: { password: 'wrong' }, headers: { 'x-forwarded-for': '203.0.113.7' },
  })
  assert.equal(failed.status, 401)
  assert.notEqual(audit.at(-1).ip, '203.0.113.7')
})

test('saving the deployment rules clears the override instead of pinning a duplicate', async () => {
  const store = memoryStore()
  await stopGateway()
  await startGateway({ trustedProxiesOverrideStore: store })
  const cookie = await login()
  await save(cookie, { proxies: ['127.0.0.1'], password: PASSWORD })
  assert.equal(store.value.length, 1)

  // The deployment default is `[]`: saving exactly that IS the deployment
  // config, so the record goes away and the source reports 'deployment'.
  const res = await save(cookie, { proxies: [], password: PASSWORD })
  assert.equal(res.status, 200)
  assert.equal(JSON.parse(res.body).trustedProxiesSource, 'deployment')
  assert.equal(store.value, null)
  assert.deepEqual(gateway.trustedProxies, [])
})

test('a cold boot restores the override from the record', async () => {
  const store = memoryStore()
  await stopGateway()
  await startGateway({ trustedProxiesOverrideStore: store })
  const cookie = await login()
  await save(cookie, { proxies: ['loopback'], password: PASSWORD })

  // What index.js does at startup: read the record, hand it to the gateway.
  await restartGateway({ trustedProxiesOverride: store.value, trustedProxiesOverrideStore: store })
  assert.deepEqual(gateway.trustedProxies, ['loopback'], 'the persisted rules are live after a restart')
  const after = await request('/login-api/settings', { cookie: await login() })
  const cfg = JSON.parse(after.body).config['dsh-auth-gateway']
  assert.equal(cfg.trustedProxiesSource, 'panel')
  assert.deepEqual(cfg.trustedProxies, ['loopback'])
})

test('without a record store the write is refused, loudly', async () => {
  await stopGateway()
  await startGateway({ trustedProxiesOverrideStore: undefined })
  const cookie = await login()
  const res = await save(cookie, { proxies: ['127.0.0.1'], password: PASSWORD })
  assert.equal(res.status, 400)
  assert.equal(JSON.parse(res.body).error, 'storage-unavailable')
  assert.ok(audit.some((e) => e.kind === 'trusted-proxies-change-failed' && e.reason === 'storage-unavailable'))
  assert.deepEqual(gateway.trustedProxies, [])
})

test('wrong passwords on this endpoint count into the shared address lockout', async () => {
  const cookie = await login()
  for (let i = 0; i < 4; i += 1) {
    const res = await save(cookie, { proxies: ['127.0.0.1'], password: 'wrong' })
    assert.equal(res.status, 401, `wrong password #${i + 1}`)
  }
  // The 5th trips the shared lockout and is answered with 429 right away;
  // the CORRECT password is then refused too — this endpoint cannot be used
  // to keep guessing.
  const trip = await save(cookie, { proxies: ['127.0.0.1'], password: 'wrong' })
  assert.equal(trip.status, 429)
  assert.equal(JSON.parse(trip.body).error, 'too-many-attempts')
  const locked = await save(cookie, { proxies: ['127.0.0.1'], password: PASSWORD })
  assert.equal(locked.status, 429)
  assert.equal(JSON.parse(locked.body).error, 'too-many-attempts')
})
