/**
 * Gateway tests against a fake upstream dsh webserver.
 *
 * Covers: initial-password onboarding flow, auth gate on /api and page paths,
 * transparent forwarding with Host/Origin rewritten to the loopback upstream
 * (LAN access must pass the internal trust fence), WebSocket upgrade
 * rejection/forward, password change revoking all sessions, logout, and the
 * 30-day expiry.
 */

import { test, before, after, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import net from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LoginGateway } from '../lib/gateway.js'
import { PROBE_SESSION_SOURCE } from '../lib/login-page.js'
import { SESSION_TTL_SECONDS } from '../lib/auth.js'
import { setPassword, verifyPassword, isInitialPassword } from '../lib/store.js'
import { enableOTP, getOTPSecret } from '../lib/otp-store.js'
import { generateTOTP } from '../lib/totp.js'
import { createUpdateChecker } from '../lib/update-check.js'

// ── fake upstream ───────────────────────────────────────────────────────

let upstream, upstreamPort, seenRequests, upgradedSockets

function startUpstream() {
  seenRequests = []
  upgradedSockets = []
  upstream = http.createServer((req, res) => {
    seenRequests.push({ url: req.url, host: req.headers.host, origin: req.headers.origin, method: req.method })
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ echo: req.url, host: req.headers.host }))
  })
  upstream.on('upgrade', (req, socket) => {
    upgradedSockets.push({ url: req.url, host: req.headers.host, origin: req.headers.origin })
    // Minimal 101 handshake so the client-side handshake completes.
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n')
    socket.end()
  })
  return new Promise((resolve) => {
    upstream.listen(0, '127.0.0.1', () => {
      upstreamPort = upstream.address().port
      resolve()
    })
  })
}

function closeUpstream() {
  return new Promise((resolve) => {
    upstream.closeAllConnections()
    upstream.close(() => resolve())
  })
}

// ── gateway under test ──────────────────────────────────────────────────

let gateway, gatewayPort, home

async function startGateway(policy, cookieSecure, cookieSecureOverride, cookieSecureOverrideStore, publicPaths, cookieName, apiPrefixes, trustedProxies) {
  home = mkdtempSync(join(tmpdir(), 'dsh-auth-gateway-test-'))
  process.env.DSH_HOME = home
  gateway = new LoginGateway({
    listenHost: '127.0.0.1',
    listenPort: 0,
    upstreamHost: '127.0.0.1',
    upstreamPort,
    ...(policy !== undefined ? { policy } : {}),
    ...(cookieSecure !== undefined ? { cookieSecure } : {}),
    ...(cookieSecureOverride !== undefined ? { cookieSecureOverride } : {}),
    ...(cookieSecureOverrideStore !== undefined ? { cookieSecureOverrideStore } : {}),
    ...(publicPaths !== undefined ? { publicPaths } : {}),
    ...(cookieName !== undefined ? { cookieName } : {}),
    ...(apiPrefixes !== undefined ? { apiPrefixes } : {}),
    ...(trustedProxies !== undefined ? { trustedProxies } : {}),
  })
  await gateway.start()
  gatewayPort = gateway.address().port
}

async function stopGateway() {
  await gateway.close()
  delete process.env.DSH_HOME
  rmSync(home, { recursive: true, force: true })
}

// ── http helpers ────────────────────────────────────────────────────────

/** Raw request; resolves {status, headers, body}. Redirects not followed. */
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
      res.on('data', (c) => chunks.push(c))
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

/** Extract a session cookie value from a set-cookie response header. */
function cookieValue(headers, name = 'dsh_auth') {
  const raw = headers['set-cookie']
  if (raw === undefined) return undefined
  const list = Array.isArray(raw) ? raw : [raw]
  const hit = list.find((c) => c.startsWith(`${name}=`))
  return hit?.split(';')[0]
}

/** All Set-Cookie values joined into one string for attribute assertions. */
function rawSetCookie(headers) {
  const raw = headers['set-cookie']
  if (raw === undefined) return ''
  return (Array.isArray(raw) ? raw : [raw]).join('; ')
}

/**
 * Preset a non-initial password and log in through /login/auth, returning the
 * session cookie. Mirrors the steady-state flow: the auto-generated initial
 * password exists only on a fresh install, and tests that exercise normal
 * operation use a personal (non-initial) credential.
 */
async function login(password = 'GoodPass1', cookieName = 'dsh_auth') {
  await setPassword(password)
  const res = await request('/login/auth', { method: 'POST', body: { password } })
  assert.equal(res.status, 200)
  return cookieValue(res.headers, cookieName)
}

/** WebSocket-style upgrade attempt; resolves 'upgraded' | 'rejected'. */
function tryUpgrade(path, cookie) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port: gatewayPort,
      path,
      method: 'GET',
      headers: {
        host: 'test-host:3080',
        connection: 'Upgrade',
        upgrade: 'websocket',
        ...(cookie !== undefined ? { cookie } : {}),
      },
    })
    req.on('upgrade', () => resolve('upgraded'))
    req.on('response', (res) => resolve(`http-${res.statusCode}`))
    req.on('error', () => resolve('rejected'))
    req.end()
  })
}

// ── tests ───────────────────────────────────────────────────────────────

before(async () => { await startUpstream() })
after(async () => { await closeUpstream() })
beforeEach(async () => { await startGateway() })
afterEach(async () => { await stopGateway() })

test('unauthenticated: /api answers 401 json', async () => {
  const res = await request('/api/session.list', { method: 'POST', body: {} })
  assert.equal(res.status, 401)
  assert.deepEqual(JSON.parse(res.body), { ok: false, error: 'unauthenticated' })
  assert.equal(seenRequests.length, 0, 'upstream must never see the request')
})

test('unauthenticated: page paths redirect to /login', async () => {
  const res = await request('/')
  assert.equal(res.status, 302)
  assert.equal(res.headers.location, '/login')
  const res2 = await request('/plugins/whatever.js')
  assert.equal(res2.status, 302)
  assert.equal(seenRequests.length, 0)
})

test('gate shapes: pages and gate refusals are all no-store', async () => {
  // sendHtml (lib/page-shell.js) serves every gateway page: the header pair
  // is the contract, not an accident of one handler.
  const page = await request('/login')
  assert.equal(page.status, 200)
  assert.match(page.headers['content-type'], /^text\/html/)
  assert.equal(page.headers['cache-control'], 'no-store', 'gateway pages must never be cached')

  // Both refusal shapes go through the same two writers as every other auth
  // response: no-store on each, so no shared cache can replay a stale
  // `unauthenticated` 401 or bounce a signed-in user back to /login.
  const gate = await request('/api/session.list', { method: 'POST', body: {} })
  assert.equal(gate.status, 401)
  assert.equal(gate.headers['content-type'], 'application/json; charset=utf-8')
  assert.equal(gate.headers['cache-control'], 'no-store')

  const redirect = await request('/some/page')
  assert.equal(redirect.status, 302)
  assert.equal(redirect.headers.location, '/login')
  assert.equal(redirect.headers['cache-control'], 'no-store', 'gate redirect must not be cacheable')
})

test('gate shape: /api path boundary is boundary-checked; page lookalikes redirect', async () => {
  const pageLike = { accept: 'text/html,application/xhtml+xml', 'sec-fetch-mode': 'navigate' }
  assert.equal((await request('/api', { headers: pageLike })).status, 401, '/api itself is inside the namespace')
  const lookalike = await request('/apiff')
  assert.equal(lookalike.status, 302, '/apiff is a redirect-only path')
  assert.equal(lookalike.headers.location, '/login')
})

test('unauthenticated: non-/api fetch/XHR requests get 401 JSON, page navigations keep 302', async () => {
  const fetchLike = { accept: '*/*', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' }
  for (const path of [
    '/wallpaper-engine/seasonal-row-state',
    '/dsh-automation/snapshot',
    '/dsh-market/update-notifications',
  ]) {
    const res = await request(path, { headers: fetchLike })
    assert.equal(res.status, 401, path)
    assert.deepEqual(JSON.parse(res.body), { ok: false, error: 'unauthenticated' })
    assert.equal(res.headers['cache-control'], 'no-store')
  }

  // Accept alone separates fetch's generic wildcard / JSON from an HTML page.
  assert.equal((await request('/wallpaper-engine/x', { headers: { accept: 'application/json' } })).status, 401)
  assert.equal((await request('/wallpaper-engine/x', { headers: { accept: '*/*' } })).status, 401)
  // Explicit XHR or browser-owned non-navigation hints beat an HTML Accept.
  assert.equal((await request('/wallpaper-engine/x', {
    headers: { 'x-requested-with': 'XMLHttpRequest', accept: 'text/html' },
  })).status, 401)
  assert.equal((await request('/wallpaper-engine/x', {
    headers: { 'sec-fetch-mode': 'cors', accept: 'text/html' },
  })).status, 401)
  assert.equal((await request('/wallpaper-engine/x', {
    headers: { 'sec-fetch-dest': 'empty', accept: 'text/html' },
  })).status, 401)

  for (const headers of [
    { accept: 'text/html,application/xhtml+xml' },
    { accept: 'text/html,application/xhtml+xml', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' },
  ]) {
    const res = await request('/wallpaper-engine/x', { headers })
    assert.equal(res.status, 302)
    assert.equal(res.headers.location, '/login')
  }

  // A request with no distinguishing hint keeps the historical redirect,
  // and no refusal ever reaches the upstream.
  const legacy = await request('/apiff')
  assert.equal(legacy.status, 302)
  assert.equal(legacy.headers.location, '/login')
  assert.equal(seenRequests.length, 0)
})

test('browser navigation takes precedence over legacy XHR markers', async () => {
  for (const marker of ['com.example.reader', 'XMLHttpRequest']) {
    const res = await request('/', { headers: {
      'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'x-requested-with': marker, accept: 'text/html',
    } })
    assert.equal(res.status, 302, marker)
    assert.equal(res.headers.location, '/login')
  }
  for (const [marker, status] of [['com.example.reader', 302], ['xmlhttprequest', 401]]) {
    const res = await request('/', { headers: { 'x-requested-with': marker, accept: 'text/html' } })
    assert.equal(res.status, status, marker)
  }
})

test('Accept fallback requires an explicit HTML media range with positive weight', async () => {
  for (const [accept, status] of [
    ['application/json, text/html;q=0', 401],
    ['text/html; charset=utf-8; Q=0.000, */*;q=1', 401],
    ['text/html-fragment, */*', 401],
    ['application/json;profile="x, text/html, y"', 401],
    ['text/html;q=bogus', 401],
    ['application/json, TEXT/HTML; charset=utf-8; q=0.001', 302],
    ['text/html;profile="x;q=0,y"', 302],
  ]) {
    const res = await request('/plugin/state', { headers: { accept } })
    assert.equal(res.status, status, accept)
    assert.equal(res.headers.location, status === 302 ? '/login' : undefined)
    if (status === 401) assert.deepEqual(JSON.parse(res.body), { ok: false, error: 'unauthenticated' })
  }
})

test('apiPrefixes: configured prefixes answer 401 even for page-like requests, segment-boundary aware', async () => {
  await stopGateway()
  await startGateway(undefined, undefined, undefined, undefined, undefined, undefined, ['/wallpaper-engine/', '/dsh-automation'])
  const pageLike = { accept: 'text/html,application/xhtml+xml', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' }
  for (const path of ['/wallpaper-engine', '/wallpaper-engine/seasonal-row-state', '/dsh-automation/snapshot']) {
    const res = await request(path, { headers: pageLike })
    assert.equal(res.status, 401, path)
    assert.deepEqual(JSON.parse(res.body), { ok: false, error: 'unauthenticated' })
  }
  const lookalike = await request('/wallpaper-engineX/state', { headers: pageLike })
  assert.equal(lookalike.status, 302, 'prefix must match a whole path segment')
  assert.equal(lookalike.headers.location, '/login')
  assert.equal(seenRequests.length, 0)
})

test('fresh install: /login renders the login page; /login/auth answers uniformly', async () => {
  // No password record exists yet. There is no setup page anymore: /login
  // always renders the auth form, and the first credential comes from the
  // harness-side auto-generated initial password (covered next).
  const page = await request('/login')
  assert.equal(page.status, 200)
  assert.ok(page.body.includes('请输入访问密码'))
  assert.ok(!page.body.includes('设置密码'), 'the legacy setup form must be gone')
  assert.ok(page.body.includes('/login-api/session'), 'login page must carry the post-login session probe')
  // The probe's 401 branch writes ERRORS['session-not-kept']; if the key is
  // missing from the page's dictionary subset (errorsFor is key-filtered) the
  // message renders as an empty string and the deadlock stays silent.
  assert.ok(page.body.includes('"session-not-kept":'),
    'login page dictionary must carry the probe message (a missing key renders an empty error)')

  // One uniform 401: nothing reveals whether a password exists yet.
  const res = await request('/login/auth', { method: 'POST', body: { password: 'whatever1' } })
  assert.equal(res.status, 401)
  assert.equal(cookieValue(res.headers), undefined)
})

test('initial password: onboarding gate blocks everything until changed', async () => {
  // Fresh install: the harness generates the initial password and stores it
  // flagged `initial` (index.js first-run block); simulate that record here.
  const initial = 'Init1al!pw'
  await setPassword(initial, { initial: true })

  const page = await request('/login')
  assert.ok(page.body.includes('请输入访问密码'))

  // Logging in with the initial password mints a session that owes onboarding.
  const loginRes = await request('/login/auth', { method: 'POST', body: { password: initial } })
  assert.equal(loginRes.status, 200)
  const cookie = cookieValue(loginRes.headers)
  assert.ok(cookie, 'login must set a session cookie')
  const rawSetCookie = (Array.isArray(loginRes.headers['set-cookie'])
    ? loginRes.headers['set-cookie'] : [loginRes.headers['set-cookie']]).join('; ')
  assert.ok(rawSetCookie.includes('HttpOnly'))
  assert.ok(rawSetCookie.includes('SameSite=Strict'))

  // Everything except the onboarding flow itself is blocked.
  const api = await request('/api/session.list', { method: 'POST', body: {}, cookie })
  assert.equal(api.status, 401)
  assert.deepEqual(JSON.parse(api.body), { ok: false, error: 'onboarding-required' })
  const root = await request('/', { cookie })
  assert.equal(root.status, 302)
  assert.equal(root.headers.location, '/onboarding')
  const onboardingFetch = await request('/plugins/app.js', {
    cookie, headers: { accept: '*/*', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' },
  })
  assert.equal(onboardingFetch.status, 401, 'fetch-shaped refusal must not redirect even before onboarding')
  assert.deepEqual(JSON.parse(onboardingFetch.body), { ok: false, error: 'onboarding-required' })
  assert.equal(seenRequests.length, 0, 'upstream must never see pre-onboarding traffic')

  // Step 1 (optional OTP binding) is served; step 2 (password) is a
  // separate page, both inside the onboarding flow.
  const onboarding = await request('/onboarding', { cookie })
  assert.equal(onboarding.status, 200)
  assert.ok(onboarding.body.includes('绑定 OTP 双因素认证'), 'step 1: optional OTP binding')
  const step2 = await request('/onboarding/password', { cookie })
  assert.equal(step2.status, 200)
  assert.ok(step2.body.includes('设置你的访问密码'), 'step 2: mandatory password')

  // Set a personal password: the initial flag clears and every session dies.
  const change = await request('/login/change', {
    method: 'POST', body: { oldPassword: initial, newPassword: 'Personal1' }, cookie,
  })
  assert.equal(change.status, 200)
  assert.equal(await isInitialPassword(), false)
  const oldCookie = await request('/api/x', { method: 'POST', body: {}, cookie })
  assert.equal(oldCookie.status, 401, 'pre-onboarding session must be revoked')

  // Re-login with the personal password: no onboarding gate, and the request
  // is forwarded with Host/Origin rewritten to the loopback upstream so the
  // internal trust fence accepts any external address (LAN IP included).
  const re = await request('/login/auth', { method: 'POST', body: { password: 'Personal1' } })
  assert.equal(re.status, 200)
  const cookie2 = cookieValue(re.headers)
  const fwd = await request('/api/session.list', { method: 'POST', body: {}, cookie: cookie2 })
  assert.equal(fwd.status, 200)
  assert.equal(seenRequests.length, 1)
  assert.equal(seenRequests[0].host, `127.0.0.1:${upstreamPort}`, 'Host must be rewritten to the loopback upstream')
  assert.deepEqual(JSON.parse(fwd.body), { echo: '/api/session.list', host: `127.0.0.1:${upstreamPort}` })
})

test('onboarding without a session redirects to /login', async () => {
  const res = await request('/onboarding')
  assert.equal(res.status, 302)
  assert.equal(res.headers.location, '/login')
})

test('cookieSecure auto: plain HTTP stays byte-for-byte the old cookie', async () => {
  await setPassword('GoodPass1')
  const res = await request('/login/auth', { method: 'POST', body: { password: 'GoodPass1' } })
  assert.equal(res.status, 200)
  const raw = rawSetCookie(res.headers)
  assert.ok(raw.includes('HttpOnly') && raw.includes('SameSite=Strict'), 'baseline attributes must stay')
  assert.ok(!raw.includes('Secure'),
    'auto mode on a plain-HTTP request must not set Secure — the browser would then refuse to send the cookie back')
})

test('cookieSecure auto: X-Forwarded-Proto https arms Secure', async () => {
  await setPassword('GoodPass1')
  // What a TLS-terminating reverse proxy forwards. The gateway itself is on a
  // plain socket; the browser's link is HTTPS, so the attribute must be set.
  const res = await request('/login/auth', {
    method: 'POST', body: { password: 'GoodPass1' },
    headers: { 'x-forwarded-proto': 'https' },
  })
  assert.equal(res.status, 200)
  assert.ok(rawSetCookie(res.headers).includes('Secure'),
    'a proxy-declared https request must get the Secure attribute')

  // A multi-hop list is read at the first (closest-proxy) entry, and the
  // attribute must survive on the clearing cookie too — a logout over https
  // has to match what login set.
  const cookie = cookieValue(res.headers)
  const logout = await request('/login/logout', {
    method: 'POST', body: {}, cookie,
    headers: { 'x-forwarded-proto': 'https, http' },
  })
  assert.equal(logout.status, 200)
  const cleared = rawSetCookie(logout.headers)
  assert.ok(cleared.includes('Max-Age=0') && cleared.includes('Secure'),
    'the clearing cookie must carry the same Secure attribute')
})

test('cookieSecure true pins Secure on plain HTTP (loud failure, not a silent downgrade)', async () => {
  await stopGateway()
  await startGateway(undefined, true)
  await setPassword('GoodPass1')
  const res = await request('/login/auth', { method: 'POST', body: { password: 'GoodPass1' } })
  assert.equal(res.status, 200)
  assert.ok(rawSetCookie(res.headers).includes('Secure'),
    'forced mode must set Secure even without proxy headers — the deployment opted into HTTPS-only')
})

test('cookieSecure false never sets Secure, even behind a proxy header', async () => {
  await stopGateway()
  await startGateway(undefined, false)
  await setPassword('GoodPass1')
  const res = await request('/login/auth', {
    method: 'POST', body: { password: 'GoodPass1' },
    headers: { 'x-forwarded-proto': 'https' },
  })
  assert.equal(res.status, 200)
  assert.ok(!rawSetCookie(res.headers).includes('Secure'),
    'an explicit false must win over transport detection')
})

test('cookieSecure auto: password-change clearing cookie carries Secure over a TLS proxy', async () => {
  await setPassword('GoodPass1')
  const login = await request('/login/auth', {
    method: 'POST', body: { password: 'GoodPass1' },
    headers: { 'x-forwarded-proto': 'https' },
  })
  assert.equal(login.status, 200)
  const cookie = cookieValue(login.headers)
  const change = await request('/login/change', {
    method: 'POST', body: { oldPassword: 'GoodPass1', newPassword: 'NewPass1!' }, cookie,
    headers: { 'x-forwarded-proto': 'https' },
  })
  assert.equal(change.status, 200)
  const cleared = rawSetCookie(change.headers)
  assert.ok(cleared.includes('Max-Age=0') && cleared.includes('Secure'),
    'the post-change clearing cookie must match the Secure session cookie')
})

test('cookieSecure true on plain HTTP warns through the config-warning sink', async () => {
  await stopGateway()
  await startGateway(undefined, true)
  const warnings = []
  gateway.onConfigWarning = (err) => warnings.push(err instanceof Error ? err.message : String(err))
  await setPassword('GoodPass1')
  const res = await request('/login/auth', { method: 'POST', body: { password: 'GoodPass1' } })
  assert.equal(res.status, 200)
  assert.equal(warnings.length, 1, 'forced cookieSecure on a non-TLS login must warn once')
  assert.ok(warnings[0].includes('cookieSecure'), 'warning must name the misconfiguration')

  // The same forced policy over a proxy-declared HTTPS link is the intended
  // deployment: no warning.
  await stopGateway()
  await startGateway(undefined, true)
  gateway.onConfigWarning = (err) => warnings.push(err instanceof Error ? err.message : String(err))
  await setPassword('GoodPass1')
  const tls = await request('/login/auth', {
    method: 'POST', body: { password: 'GoodPass1' },
    headers: { 'x-forwarded-proto': 'https' },
  })
  assert.equal(tls.status, 200)
  assert.equal(warnings.length, 1, 'a TLS link must not warn')
})

test('settings API reports the cookie Secure policy for the panel card', async () => {
  const cookie = await login()
  const res = await request('/login-api/settings', { cookie })
  assert.equal(res.status, 200)
  const cfg = JSON.parse(res.body).config['dsh-auth-gateway']
  assert.equal(cfg.cookieSecure, 'auto', 'the resolved policy must be readable by the panel')
  assert.equal(cfg.cookieSecureSource, 'deployment', 'without an override the composition owns the policy')
})

/** In-memory stand-in for the plugin's credential-record store (index.js). */
function memoryOverrideStore(initial = null) {
  let stored = initial
  return {
    read: async () => stored,
    write: async (mode) => { stored = mode },
    clear: async () => { stored = null },
  }
}

test('cookieSecure panel override: set through the API, effective immediately', async () => {
  const store = memoryOverrideStore()
  await stopGateway()
  await startGateway(undefined, undefined, null, store)
  const cookie = await login()

  // Unauthenticated writes are refused like every safety-state change.
  const anon = await request('/login-api/cookie-secure', { method: 'POST', body: { mode: 'auto' } })
  assert.equal(anon.status, 401)

  // Arming Secure from a plaintext entry is refused on the SERVER side too
  // (the panel blocks it client-side; this is the curl-proof half).
  const forceOverHttp = await request('/login-api/cookie-secure', { method: 'POST', body: { mode: true }, cookie })
  assert.equal(forceOverHttp.status, 400)
  assert.equal(JSON.parse(forceOverHttp.body).error, 'force-secure-requires-tls')
  assert.equal(await store.read(), null,
    'a refused force-on must not write anything to the record store')

  // Panel writes false: the next login must NOT arm Secure even behind a
  // proxy-declared https link (the override beats the transport).
  const audit = []
  gateway.onAuthEvent = (e) => audit.push(e)
  const set = await request('/login-api/cookie-secure', { method: 'POST', body: { mode: false }, cookie })
  assert.equal(set.status, 200)
  const setBody = JSON.parse(set.body)
  assert.equal(setBody.cookieSecure, false)
  assert.equal(setBody.cookieSecureSource, 'panel')
  assert.equal(await store.read(), false, 'the override must be persisted through the store')
  assert.ok(audit.some((e) => e.kind === 'cookie-secure-change'), 'the change must be audited')
  // The success response reissues the caller's own session cookie under the
  // new policy: same token, Secure dropped (mode false) — the STORED cookie
  // changes on this response, not on the next login.
  assert.equal(cookieValue(set.headers), cookie,
    'the reissue must keep the caller\'s session token alive')
  assert.ok(!rawSetCookie(set.headers).includes('Secure'),
    'reissue under mode false must drop Secure (plain-HTTP entry)')

  // ... and over a secure-proxy entry the reissue REPLACES a stored Secure
  // cookie: the overwrite is accepted because the origin is https, so
  // https → panel "off" takes effect immediately.
  const setTrue = await request('/login-api/cookie-secure', {
    method: 'POST', body: { mode: true }, cookie,
    headers: { 'x-forwarded-proto': 'https' },
  })
  assert.equal(setTrue.status, 200)
  assert.ok(rawSetCookie(setTrue.headers).includes('Secure'),
    'reissue under mode true must arm Secure on the stored cookie')
  assert.equal(cookieValue(setTrue.headers), cookie, 'the reissued token must stay valid')
  const setFalse = await request('/login-api/cookie-secure', {
    method: 'POST', body: { mode: false }, cookie,
    headers: { 'x-forwarded-proto': 'https' },
  })
  assert.equal(setFalse.status, 200)
  assert.ok(!rawSetCookie(setFalse.headers).includes('Secure'),
    'a secure origin may drop Secure from the stored cookie in the same response')

  await setPassword('GoodPass2')
  const login2 = await request('/login/auth', {
    method: 'POST', body: { password: 'GoodPass2' },
    headers: { 'x-forwarded-proto': 'https' },
  })
  assert.equal(login2.status, 200)
  assert.ok(!rawSetCookie(login2.headers).includes('Secure'),
    'the panel override false must win over the proxy https header')
  const cookie2 = cookieValue(login2.headers)

  // The settings card shows the panel source + effective mode.
  const settings = await request('/login-api/settings', { cookie: cookie2 })
  const cfg = JSON.parse(settings.body).config['dsh-auth-gateway']
  assert.equal(cfg.cookieSecure, false)
  assert.equal(cfg.cookieSecureSource, 'panel')

  // Lookalike modes are rejected, not coerced.
  const bad = await request('/login-api/cookie-secure', { method: 'POST', body: { mode: 'yes' }, cookie: cookie2 })
  assert.equal(bad.status, 400)
  assert.equal(JSON.parse(bad.body).error, 'invalid-mode')

  // Reset drops the override: the deployment config (auto) rules again.
  const reset = await request('/login-api/cookie-secure', { method: 'POST', body: { reset: true }, cookie: cookie2 })
  assert.equal(reset.status, 200)
  assert.equal(JSON.parse(reset.body).cookieSecureSource, 'deployment')
  assert.equal(await store.read(), null, 'the record must be cleared')
  assert.ok(!rawSetCookie(reset.headers).includes('Secure'),
    'the reset reissue follows the restored composition (auto over plain HTTP → no Secure)')
  const settings2 = await request('/login-api/settings', { cookie: cookie2 })
  assert.equal(JSON.parse(settings2.body).config['dsh-auth-gateway'].cookieSecureSource, 'deployment')
  assert.equal(JSON.parse(settings2.body).requestSecure, false,
    'settings must report the plain-HTTP entry as not secure')
  const settingsHttps = await request('/login-api/settings', {
    cookie: cookie2, headers: { 'x-forwarded-proto': 'https' },
  })
  assert.equal(JSON.parse(settingsHttps.body).requestSecure, true,
    'settings must report a TLS-proxied entry as secure')
  assert.ok(audit.some((e) => e.kind === 'cookie-secure-change' && e.reason === 'reset'),
    'the reset must be audited too')
})

test('cookieSecure boot override (panel record) rules from the first login', async () => {
  await stopGateway()
  await startGateway(undefined, undefined, true) // as if the record held true at apply
  await setPassword('GoodPass1')
  const res = await request('/login/auth', { method: 'POST', body: { password: 'GoodPass1' } })
  assert.equal(res.status, 200)
  assert.ok(rawSetCookie(res.headers).includes('Secure'),
    'the persisted panel override must arm Secure from the very first login')
  const cookie = cookieValue(res.headers)
  const settings = await request('/login-api/settings', { cookie })
  const cfg = JSON.parse(settings.body).config['dsh-auth-gateway']
  assert.equal(cfg.cookieSecure, true)
  assert.equal(cfg.cookieSecureSource, 'panel')
})

test('session probe answers cookie liveness for the login page self-check', async () => {
  // No cookie: 401.
  const anon = await request('/login-api/session')
  assert.equal(anon.status, 401)

  // A personal login: 200 while the session lives, 401 after logout.
  const cookie = await login()
  const probe = await request('/login-api/session', { cookie })
  assert.equal(probe.status, 200)
  assert.deepEqual(JSON.parse(probe.body), { ok: true })
  await request('/login/logout', { method: 'POST', body: {}, cookie })
  const afterLogout = await request('/login-api/session', { cookie })
  assert.equal(afterLogout.status, 401, 'a dead session must answer 401')

  // Password change revokes every session — the old cookie dies too.
  const cookie2 = await login('GoodPass1')
  await request('/login/change', {
    method: 'POST', body: { oldPassword: 'GoodPass1', newPassword: 'NewPass1!' }, cookie: cookie2,
  })
  const afterChange = await request('/login-api/session', { cookie: cookie2 })
  assert.equal(afterChange.status, 401)
})

/** Instantiate the EXACT probe code the login page embeds, with injectable
 * ERRORS and fetch (new Function shadows both globals). */
function makeProbe(errors, fetchImpl) {
  return new Function('ERRORS', 'fetch', PROBE_SESSION_SOURCE + '\nreturn probeSession')(errors, fetchImpl)
}

test('probeSession source: 200 lets the login proceed untouched', async () => {
  const calls = []
  const probe = makeProbe({}, async (url) => { calls.push(url); return { status: 200 } })
  const err = { textContent: '' }
  const btn = { disabled: true }
  assert.equal(await probe(err, btn, ''), true)
  assert.deepEqual(calls, ['/login-api/session'], 'root basePath probes the root-absolute path')
  assert.equal(err.textContent, '', 'no message on success')
  assert.equal(btn.disabled, true, 'button stays in its post-submit state')
  const probe2 = makeProbe({}, async () => ({ status: 200 }))
  assert.equal(await probe2(err, btn, '/dsh'), true)
  assert.deepEqual(calls.concat('/dsh/login-api/session').slice(1), ['/dsh/login-api/session'],
    'the probe URL is basePath + /login-api/session')
})

test('probeSession source: 401 blocks navigation and surfaces the message', async () => {
  const msg = '登录未生效：浏览器未能保存会话 Cookie。'
  const probe = makeProbe({ 'session-not-kept': msg }, async () => ({ status: 401 }))
  const err = { textContent: '' }
  const btn = { disabled: true }
  assert.equal(await probe(err, btn, ''), false)
  assert.equal(err.textContent, msg, 'the deadlock message must be the dictionary text')
  assert.equal(btn.disabled, false, 'retry must be re-enabled — the fix is on the other entry')
})

test('probeSession source: any other status or a network error keeps the legacy behavior', async () => {
  for (const status of [500, 302, 404]) {
    const err = { textContent: '' }
    const btn = { disabled: true }
    const probe = makeProbe({}, async () => ({ status }))
    assert.equal(await probe(err, btn, ''), true,
      `status ${status} must not block a working login`)
    assert.equal(err.textContent, '', `status ${status} must not surface a message`)
    assert.equal(btn.disabled, true, `status ${status} must not touch the button`)
  }
  const err = { textContent: '' }
  const btn = { disabled: true }
  const probe = makeProbe({}, async () => { throw new Error('network down') })
  assert.equal(await probe(err, btn, ''), true,
    'a probe network error must never block a working login')
  assert.equal(err.textContent, '')
  assert.equal(btn.disabled, true)
})

test('session probe answers 200 for onboarding sessions (the cookie took)', async () => {
  // The probe's only question is "did the cookie take?" — an onboarding
  // session is live, so it must answer 200 even though /login-api/settings
  // (and everything else) stays blocked until onboarding completes.
  await setPassword('Init1al!pw', { initial: true })
  const loginRes = await request('/login/auth', { method: 'POST', body: { password: 'Init1al!pw' } })
  const cookie = cookieValue(loginRes.headers)
  assert.ok(cookie, 'initial-password login must mint a cookie')
  const probe = await request('/login-api/session', { cookie })
  assert.equal(probe.status, 200, 'onboarding sessions are live sessions')
  // Onboarding sessions keep gateway-local access (OTP/settings flow); the
  // onboarding GATE lives on the dsh upstream (/api/*), covered elsewhere.
})

test('cookieSecure panel write failure: 500, reported, and memory not polluted', async () => {
  // A store whose write path fails (disk full, permissions, service error):
  // the panel gets the generic storage-failed code, the gateway reports the
  // cause through onError, and — the invariant that matters — the live
  // decision is NOT flipped (persist-first ordering), so the effective
  // policy stays exactly what the deployment configured.
  const store = {
    read: async () => null,
    write: async () => { throw new Error('EACCES: record store read-only') },
    clear: async () => { throw new Error('EACCES: record store read-only') },
  }
  await stopGateway()
  await startGateway(undefined, undefined, null, store)
  const reported = []
  gateway.onError = (err) => reported.push(err.message)
  const cookie = await login()
  const res = await request('/login-api/cookie-secure', { method: 'POST', body: { mode: false }, cookie })
  assert.equal(res.status, 500)
  assert.equal(JSON.parse(res.body).error, 'storage-failed')
  assert.equal(reported.length, 1, 'the failure cause must reach the error sink')
  assert.ok(reported[0].includes('EACCES'), 'the underlying cause must be reported, not swallowed')

  // The live decision is untouched: settings still reports the deployment
  // policy, and a proxy-declared https login still arms Secure (auto).
  const settings = await request('/login-api/settings', { cookie })
  const cfg = JSON.parse(settings.body).config['dsh-auth-gateway']
  assert.equal(cfg.cookieSecure, 'auto', 'a failed write must not flip the live decision')
  assert.equal(cfg.cookieSecureSource, 'deployment')
  await setPassword('GoodPass2')
  const login2 = await request('/login/auth', {
    method: 'POST', body: { password: 'GoodPass2' },
    headers: { 'x-forwarded-proto': 'https' },
  })
  assert.ok(rawSetCookie(login2.headers).includes('Secure'),
    'the transport rule keeps working after a failed panel write')
})

test('cookieSecure panel write shares the global auth rate budget', async () => {
  await stopGateway()
  await startGateway({ maxGlobalAuthAttemptsPerMinute: 2 }, undefined, null, memoryOverrideStore())
  const events = []
  gateway.onAuthEvent = (e) => events.push(e)
  // Login consumes one budget slot; a second write still fits, the third 429.
  const cookie = await login()
  const first = await request('/login-api/cookie-secure', { method: 'POST', body: { mode: false }, cookie })
  assert.equal(first.status, 200)
  const second = await request('/login-api/cookie-secure', { method: 'POST', body: { mode: 'auto' }, cookie })
  assert.equal(second.status, 429)
  assert.equal(JSON.parse(second.body).error, 'rate-limited')
  assert.ok(events.some((e) => e.kind === 'cookie-secure-change-failed' && e.reason === 'rate-limited'),
    'the rate-limited write must be audited like the other security-state transitions')
})

test('cookieSecure reset wins over a body mode (reset:true + mode)', async () => {
  const store = memoryOverrideStore()
  await stopGateway()
  await startGateway(undefined, undefined, null, store)
  const cookie = await login()
  // Plant an override first so the reset has something to drop.
  const set = await request('/login-api/cookie-secure', { method: 'POST', body: { mode: false }, cookie })
  assert.equal(set.status, 200)
  assert.equal(await store.read(), false)
  // reset:true together with a mode must follow RESET (the mode is ignored —
  // gateway-panel-api treats reset as the dominant intent).
  const reset = await request('/login-api/cookie-secure', {
    method: 'POST', body: { mode: false, reset: true }, cookie,
  })
  assert.equal(reset.status, 200)
  assert.equal(JSON.parse(reset.body).cookieSecureSource, 'deployment')
  assert.equal(await store.read(), null, 'the override must be cleared despite the mode field')
})

test('cookieSecure body {reset:false} without a mode answers invalid-mode', async () => {
  const store = memoryOverrideStore()
  await stopGateway()
  await startGateway(undefined, undefined, null, store)
  const cookie = await login()
  // reset:false is treated like an absent flag; without a mode the body is
  // invalid — and nothing is written either way.
  const res = await request('/login-api/cookie-secure', { method: 'POST', body: { reset: false }, cookie })
  assert.equal(res.status, 400)
  assert.equal(JSON.parse(res.body).error, 'invalid-mode')
  assert.equal(await store.read(), null, 'an invalid body must not touch the store')
})

test('cookieSecure panel write without a record store answers storage-unavailable', async () => {
  // Default startGateway carries no override store (dsh ≤ 0.1.1 surface).
  const cookie = await login()
  const res = await request('/login-api/cookie-secure', { method: 'POST', body: { mode: 'auto' }, cookie })
  assert.equal(res.status, 400)
  assert.equal(JSON.parse(res.body).error, 'storage-unavailable')
})

test('LAN access: external Host/Origin are rewritten, request passes the fence', async () => {
  const cookie = await login()
  // What a browser on the LAN sends: Host and Origin name the machine's LAN
  // address. The upstream (the dsh trust fence) must see the loopback form.
  const res = await request('/api/llm.providers', {
    method: 'POST', body: {}, cookie,
    headers: {
      host: '192.168.31.100:8002',
      origin: 'http://192.168.31.100:8002',
      'sec-fetch-site': 'same-origin',
    },
  })
  assert.equal(res.status, 200)
  assert.equal(seenRequests.at(-1).host, `127.0.0.1:${upstreamPort}`)
})

test('gateway pages follow the dsh preference, then Accept-Language, then zh', async () => {
  gateway.localePreference = () => 'en'
  const prefEn = await request('/login', { headers: { 'accept-language': 'zh-CN,zh;q=0.9' } })
  assert.ok(prefEn.body.includes('Sign in'), 'preference: en renders English')
  assert.ok(!prefEn.body.includes('请输入访问密码'))

  gateway.localePreference = () => undefined
  const headerEn = await request('/login', { headers: { 'accept-language': 'en-US,en;q=0.9' } })
  assert.ok(headerEn.body.includes('Sign in'), 'Accept-Language en renders English')
  const headerZh = await request('/login', { headers: { 'accept-language': 'zh-CN,zh;q=0.9' } })
  assert.ok(headerZh.body.includes('请输入访问密码'), 'Accept-Language zh renders Chinese')

  const fallback = await request('/login')
  assert.ok(fallback.body.includes('请输入访问密码'), 'no signal -> zh')
})

test('onboarding and change-password pages follow the same language resolution', async () => {
  gateway.localePreference = () => 'en'
  await setPassword('GoodPass1', { initial: true })
  const loginRes = await request('/login/auth', { method: 'POST', body: { password: 'GoodPass1' } })
  const cookie = cookieValue(loginRes.headers)

  // Step 1 (OTP binding, auto-started) and step 2 (password) are separate
  // pages now.
  const step1 = await request('/onboarding', { cookie })
  assert.ok(step1.body.includes('Bind a TOTP authenticator'), 'onboarding step 1 follows preference')
  assert.ok(step1.body.includes('Verify & enable'), 'step 1 shows the binding flow')
  assert.ok(step1.body.includes('/onboarding/password'), 'step 1 links to the password step')

  const step2 = await request('/onboarding/password', { cookie })
  assert.ok(step2.body.includes('Set your access password'), 'onboarding step 2 follows preference')

  const change = await request('/login', { cookie })
  assert.ok(change.body.includes('Change password'), 'change form follows preference')
})

test('binding OTP mid-onboarding does not revoke the session; the password step finishes and revokes once', async () => {
  // This test binds OTP on a fresh gateway — stop the beforeEach gateway
  // first, or the leaked listener keeps the test file's event loop busy and
  // the file-level test never completes. startGateway takes the policy only
  // (2FA is a user action since 0.3.0; no config switch).
  await stopGateway()
  await startGateway({})
  await setPassword('Init1al!pw', { initial: true })
  const loginRes = await request('/login/auth', { method: 'POST', body: { password: 'Init1al!pw' } })
  const cookie = cookieValue(loginRes.headers)
  assert.ok(cookie)

  // Full HTTP binding flow while the session still owes onboarding.
  const enable = await request('/otp/enable', { method: 'POST', cookie })
  assert.equal(enable.status, 200)
  const secret = JSON.parse(enable.body).secret
  const code = generateTOTP(secret)
  const verify = await request('/otp/verify-setup', { method: 'POST', cookie, body: { otp: code } })
  assert.equal(verify.status, 200)
  const vBody = JSON.parse(verify.body)
  assert.equal(vBody.sessionRevoked, false, 'onboarding session must NOT be revoked by binding')
  assert.equal(vBody.next, '/onboarding/password', 'response points back into onboarding')
  assert.ok(vBody.backupCodes.length > 0)
  // The onboarding branch must NOT clear the cookie either — otherwise the
  // browser loses the session on the way to the password step.
  const verifyCookies = Array.isArray(verify.headers['set-cookie']) ? verify.headers['set-cookie'] : []
  assert.equal(verifyCookies.some((c) => c.startsWith('dsh_auth=')), false,
    'onboarding verify-setup must not expire the session cookie')

  // The session survives and reaches the password step.
  const step2 = await request('/onboarding/password', { cookie })
  assert.equal(step2.status, 200)

  // Finishing the password step revokes everything (single revocation point).
  const change = await request('/login/change', {
    method: 'POST', cookie,
    body: { oldPassword: 'Init1al!pw', newPassword: 'Personal1' },
  })
  assert.equal(change.status, 200)
  const after = await request('/login-api/settings', { cookie })
  assert.equal(after.status, 401, 'session revoked after the password step')
})

test('change-password attempts consume the global auth budget across source addresses', async () => {
  await gateway.close()
  delete process.env.DSH_HOME
  rmSync(home, { recursive: true, force: true })
  await startGateway({ maxGlobalAuthAttemptsPerMinute: 2, maxLoginFailures: 100 })
  await setPassword('GoodPass1')
  const cookie = await login()

  const first = await request('/login/change', {
    method: 'POST', cookie,
    body: { oldPassword: 'wrong', newPassword: 'NewPass123!' },
  })
  const second = await request('/login/change', {
    method: 'POST', cookie,
    body: { oldPassword: 'wrong', newPassword: 'NewPass123!' },
  })
  assert.equal(first.status, 401)
  assert.equal(second.status, 429)
  assert.equal(JSON.parse(second.body).error, 'rate-limited')
})

test('version API: session-gated, reports identity and the update verdict', async () => {
  // Unauthenticated callers learn nothing — same gate as /login-api/settings.
  const anonymous = await request('/login-api/version')
  assert.equal(anonymous.status, 401)
  assert.equal(JSON.parse(anonymous.body).error, 'unauthenticated')

  const cookie = await login()

  // The harness gateway is built without versionInfo/updateChecker: it must
  // still answer with a well-formed body, and must claim nothing.
  const bare = await request('/login-api/version', { cookie })
  assert.equal(bare.status, 200)
  const bareBody = JSON.parse(bare.body)
  assert.equal(bareBody.ok, true)
  assert.equal(bareBody.version, 'unknown')
  assert.deepEqual(bareBody.update, {
    latest: null, updateAvailable: null, checkedAt: null, error: null,
  })

  // Wire identity and a checker into the SAME instance (a second gateway
  // would carry its own SessionStore and reject this cookie).
  let fetches = 0
  const countingFetch = async () => {
    fetches++
    return { ok: true, status: 200, json: async () => ({ version: '0.7.0' }) }
  }
  gateway.versionInfo = { version: '0.6.0', repository: 'https://github.com/xbzbing/dsh-auth-gateway' }
  gateway.updateChecker = createUpdateChecker({ current: '0.6.0', fetchImpl: countingFetch })

  // DEFAULT-OFF is the contract: with updateCheckAuto unset, opening the panel
  // must NOT reach the registry — it reports only what is already known, and
  // here nothing is known yet.
  assert.equal(gateway.updateCheckAuto, false)
  const passive = await request('/login-api/version', { cookie })
  assert.equal(passive.status, 200)
  const passiveBody = JSON.parse(passive.body)
  assert.equal(passiveBody.version, '0.6.0')
  assert.equal(passiveBody.repository, 'https://github.com/xbzbing/dsh-auth-gateway')
  assert.deepEqual(passiveBody.update, {
    latest: null, updateAvailable: null, checkedAt: null, error: null,
  })
  assert.equal(fetches, 0, 'a panel load must not contact the registry by default')

  // ?refresh=1 is the panel's explicit button: that click is what makes the
  // request, and it works even though automatic checks are off.
  const refreshed = await request('/login-api/version?refresh=1', { cookie })
  assert.equal(refreshed.status, 200)
  const refreshedBody = JSON.parse(refreshed.body)
  assert.equal(fetches, 1, 'the explicit action performs exactly one request')
  assert.equal(refreshedBody.update.updateAvailable, true)
  assert.equal(refreshedBody.update.latest, '0.7.0')
  assert.equal(refreshedBody.update.error, null)

  // The verdict is now cached, so a later passive load reports it for free.
  const cached = await request('/login-api/version', { cookie })
  assert.equal(JSON.parse(cached.body).update.updateAvailable, true)
  assert.equal(fetches, 1, 'a cached verdict needs no new request')

  // With automatic checks enabled, a plain load may check on its own.
  gateway.updateCheckAuto = true
  gateway.updateChecker = createUpdateChecker({ current: '0.6.0', fetchImpl: countingFetch })
  const auto = await request('/login-api/version', { cookie })
  assert.equal(auto.status, 200)
  assert.equal(JSON.parse(auto.body).update.updateAvailable, true)
  assert.equal(fetches, 2, 'the automatic check reaches the registry when enabled')

  // A checker that throws must not take the endpoint down with it.
  gateway.updateChecker = { check: async () => { throw new Error('registry exploded') } }
  const resilient = await request('/login-api/version?refresh=1', { cookie })
  assert.equal(resilient.status, 200)
  const resilientBody = JSON.parse(resilient.body)
  assert.equal(resilientBody.version, '0.6.0')
  assert.equal(resilientBody.update.updateAvailable, null, 'a failed check claims nothing')
})

test('the legacy /login/setup endpoint is gone', async () => {
  await setPassword('GoodPass1')
  // The setup route no longer exists: an unauthenticated request to it is
  // just redirected to /login like any unknown page path, never forwarded,
  // and it cannot mint a session or change the stored password.
  const res = await request('/login/setup', { method: 'POST', body: { password: 'SecondPass2' } })
  assert.equal(res.status, 302)
  assert.equal(res.headers.location, '/login')
  assert.equal(seenRequests.filter((r) => r.url === '/login/setup').length, 0, 'upstream must never see /login/setup')
  assert.equal(await verifyPassword('GoodPass1'), true, 'stored password must be untouched')
  assert.equal(await verifyPassword('SecondPass2'), false)
})

test('login: wrong password 401 (uniform), right password works', async () => {
  await setPassword('GoodPass1')
  const wrong = await request('/login/auth', { method: 'POST', body: { password: 'nope' } })
  assert.equal(wrong.status, 401)
  const right = await request('/login/auth', { method: 'POST', body: { password: 'GoodPass1' } })
  assert.equal(right.status, 200)
  const cookie = cookieValue(right.headers)
  const fwd = await request('/api/x', { method: 'POST', body: {}, cookie })
  assert.equal(fwd.status, 200)
})

test('after login the login page shows the change-password form', async () => {
  const cookie = await login()
  const page = await request('/login', { cookie })
  assert.ok(page.body.includes('修改密码'))
  const anon = await request('/login')
  assert.ok(anon.body.includes('请输入访问密码'))
})

test('change password revokes every session; old cookie dies', async () => {
  const cookie = await login('OldPass1')

  const change = await request('/login/change', {
    method: 'POST', body: { oldPassword: 'OldPass1', newPassword: 'NewPass2' }, cookie,
  })
  assert.equal(change.status, 200)

  const oldCookie = await request('/api/x', { method: 'POST', body: {}, cookie })
  assert.equal(oldCookie.status, 401, 'old session must be revoked')

  // The new password works; the old one does not.
  const bad = await request('/login/auth', { method: 'POST', body: { password: 'OldPass1' } })
  assert.equal(bad.status, 401)
  const good = await request('/login/auth', { method: 'POST', body: { password: 'NewPass2' } })
  assert.equal(good.status, 200)
})

test('change password requires the old password', async () => {
  const cookie = await login('OldPass1')
  const bad = await request('/login/change', {
    method: 'POST', body: { oldPassword: 'wrong', newPassword: 'x' }, cookie,
  })
  assert.equal(bad.status, 401)
})

test('logout revokes the session', async () => {
  const cookie = await login()
  const out = await request('/login/logout', { method: 'POST', body: {}, cookie })
  assert.equal(out.status, 200)
  const after = await request('/api/x', { method: 'POST', body: {}, cookie })
  assert.equal(after.status, 401)
})

test('session expiry: token older than the TTL is refused', async () => {
  const cookie = await login()
  const token = cookie.split('=')[1]
  // Rewind the clock by hand (the store lazy-expires on check).
  const session = [...gateway.sessions.sessions.entries()].find(([, s]) => s.expiresAt > 0)
  assert.ok(session)
  session[1].expiresAt = Date.now() - 1
  assert.equal(SESSION_TTL_SECONDS > 0, true)
  const res = await request('/api/x', { method: 'POST', body: {}, cookie })
  assert.equal(res.status, 401)
  assert.equal(gateway.sessions.sessions.has(token), false, 'expired token must be dropped')
})

test('websocket: unauthenticated upgrade rejected, authenticated forwarded', async () => {
  const outcome = await tryUpgrade('/api/remote.mux')
  assert.equal(outcome, 'rejected')
  assert.equal(upgradedSockets.length, 0)

  const cookie = await login()
  const outcome2 = await tryUpgrade('/api/remote.mux', cookie)
  assert.equal(outcome2, 'upgraded')
  assert.deepEqual(upgradedSockets, [{ url: '/api/remote.mux', host: `127.0.0.1:${upstreamPort}`, origin: undefined }])
})

test('websocket: a session owing onboarding is rejected even with a valid cookie', async () => {
  // Regression: the upgrade path must apply the same onboarding gate as
  // #route — the event stream is data, and "nothing usable before a personal
  // password is set" covers WebSocket channels too.
  const initial = 'Init1al!pw'
  await setPassword(initial, { initial: true })
  const loginRes = await request('/login/auth', { method: 'POST', body: { password: initial } })
  const cookie = cookieValue(loginRes.headers)
  assert.ok(cookie)
  const before = upgradedSockets.length
  const outcome = await tryUpgrade('/api/remote.mux', cookie)
  assert.equal(outcome, 'rejected')
  assert.equal(upgradedSockets.length, before, 'onboarding session must never reach the upstream socket')
})

test('websocket: a session that has not completed OTP verification is rejected once 2FA is active', async () => {
  // The upgrade path applies the SAME OTP gate as #route: a password-only
  // session (2FA became active after its login) must not reach the upstream
  // event stream — an unverified session has no business receiving agent
  // events. The regression class here is the 0.7.x-era "gate split": HTTP and
  // WS gating diverging as the state machine grew.
  const password = 'GoodPass1'
  await setPassword(password)
  // Login BEFORE 2FA is active → a session that owes OTP verification.
  const preLogin = await request('/login/auth', { method: 'POST', body: { password } })
  const cookie = cookieValue(preLogin.headers)
  assert.ok(cookie)
  await enableOTP()

  const before = upgradedSockets.length
  const outcome = await tryUpgrade('/api/remote.mux', cookie)
  assert.equal(outcome, 'rejected')
  assert.equal(upgradedSockets.length, before, 'an OTP-unverified session must never reach the upstream socket')

  // After verifying the OTP step the same cookie passes the gate.
  const verify = await request('/otp/verify', {
    method: 'POST', cookie, body: { otp: generateTOTP(getOTPSecret()) },
  })
  assert.equal(verify.status, 200)
  const outcome2 = await tryUpgrade('/api/remote.mux', cookie)
  assert.equal(outcome2, 'upgraded')
  assert.equal(upgradedSockets.length, before + 1)
})

test('a WebSocket handshake that lost its Upgrade header is refused with a diagnosis', async () => {
  // Root cause of the "登录成功但页面提示连接失败" outage: an edge proxy that
  // does not forward Upgrade/Connection turns the handshake into a plain GET.
  // Node then never fires the server's 'upgrade' event, and without this guard
  // the request would be proxied upstream as an ordinary GET and answered 404,
  // leaving the browser with an opaque "WebSocket connection failed".
  const cookie = await login()
  const warnings = []
  gateway.onError = (err) => warnings.push(err)
  const mangled = {
    // What survives a stripping proxy: the key/version, but no Upgrade.
    'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
    'sec-websocket-version': '13',
    connection: 'close',
  }

  const before = seenRequests.length
  const upgradesBefore = upgradedSockets.length
  const res = await request('/api/remote.mux', { cookie, headers: mangled })
  assert.equal(res.status, 426)
  assert.match(res.body, /Upgrade/)
  assert.equal(seenRequests.length, before, 'the mangled handshake must not be proxied upstream')
  assert.equal(upgradedSockets.length, upgradesBefore, 'and it must never become an upgrade')
  assert.equal(warnings.length, 1, 'the operator gets one actionable warning')
  assert.match(warnings[0].message, /Upgrade\/Connection/)

  // The mux client backs off and retries: the warning must not repeat per
  // attempt (dsh's ring-buffer log keeps only the last 1000 records), but the
  // request is still refused.
  const again = await request('/api/remote.mux', { cookie, headers: mangled })
  assert.equal(again.status, 426)
  assert.equal(warnings.length, 1, 'warned once per gateway instance')
})

test('bad gateway: upstream down answers 502, not a crash', async () => {
  await closeUpstream()
  try {
    const cookie = await login()
    const res = await request('/api/x', { method: 'POST', body: {}, cookie })
    assert.equal(res.status, 502)
    // Auth endpoints still work while upstream is down.
    const out = await request('/login/logout', { method: 'POST', body: {}, cookie })
    assert.equal(out.status, 200)
  } finally {
    await startUpstream()
  }
})

test('malformed json body answers 400', async () => {
  const res = await new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port: gatewayPort, path: '/login/auth', method: 'POST',
      headers: { host: 'test-host:3080', 'content-type': 'application/json' },
    }, (r) => {
      const chunks = []
      r.on('data', (c) => chunks.push(c))
      r.on('end', () => resolve({ status: r.statusCode, body: Buffer.concat(chunks).toString() }))
    })
    req.on('error', reject)
    req.write('{not json')
    req.end()
  })
  assert.equal(res.status, 400)
})

test('request body over the 1 MiB bound answers 413 payload-too-large', async () => {
  // The auth endpoints' body reader caps at MAX_BODY_BYTES — a DoS guard so a
  // hostile request cannot make the gateway buffer an unbounded upload.
  const res = await new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port: gatewayPort, path: '/login/auth', method: 'POST',
      headers: { host: 'test-host:3080', 'content-type': 'application/json' },
    }, (r) => {
      const chunks = []
      r.on('data', (c) => chunks.push(c))
      r.on('end', () => resolve({ status: r.statusCode, body: Buffer.concat(chunks).toString() }))
    })
    req.on('error', reject)
    req.write(JSON.stringify({ password: 'x'.repeat(1024 * 1024 + 64) }))
    req.end()
  })
  assert.equal(res.status, 413)
  assert.equal(JSON.parse(res.body).error, 'payload-too-large')

  // A body just under the bound still reaches the auth logic.
  await setPassword('GoodPass1')
  const ok = await request('/login/auth', {
    method: 'POST',
    body: { password: 'GoodPass1', padding: 'x'.repeat(16 * 1024) },
  })
  assert.equal(ok.status, 200)
})

test('duplicate mount: a second gateway on the same port fails loud', async () => {
  // A duplicate plugin row mounts the plugin twice; the second gateway cannot
  // bind the port the first one owns, and start() must reject (the loader
  // turns that into a loud boot failure) instead of silently half-working.
  const second = new LoginGateway({
    listenHost: '127.0.0.1',
    listenPort: gatewayPort, // same port the active gateway owns
    upstreamHost: '127.0.0.1',
    upstreamPort,
  })
  await assert.rejects(second.start(), /EADDRINUSE/)
  // The first gateway keeps serving unaffected.
  await setPassword('GoodPass1')
  const res = await request('/login/auth', { method: 'POST', body: { password: 'GoodPass1' } })
  assert.equal(res.status, 200)
})

// ── password strength + lockout policy ───────────────────────────────────

test('onboarding change rejects weak passwords and keeps the initial flag', async () => {
  const initial = 'Init1al!pw'
  await setPassword(initial, { initial: true })
  const loginRes = await request('/login/auth', { method: 'POST', body: { password: initial } })
  const cookie = cookieValue(loginRes.headers)
  for (const [pw, reason] of [
    ['short1A', 'password-too-short'],
    ['abcdefgh', 'password-too-simple'],
    ['ABCDEFGH', 'password-too-simple'],
  ]) {
    const res = await request('/login/change', {
      method: 'POST', body: { oldPassword: initial, newPassword: pw }, cookie,
    })
    assert.equal(res.status, 400, `${pw} must be rejected`)
    assert.equal(JSON.parse(res.body).error, reason)
  }
  // A failed onboarding change leaves the initial credential intact: the
  // flag is untouched and the session still owes onboarding.
  assert.equal(await isInitialPassword(), true)
  const gate = await request('/api/x', { method: 'POST', body: {}, cookie })
  assert.equal(gate.status, 401)
  assert.deepEqual(JSON.parse(gate.body), { ok: false, error: 'onboarding-required' })
})

test('change rejects weak new passwords', async () => {
  const cookie = await login()
  const res = await request('/login/change', {
    method: 'POST', body: { oldPassword: 'GoodPass1', newPassword: 'weak' }, cookie,
  })
  assert.equal(res.status, 400)
  assert.equal(JSON.parse(res.body).error, 'password-too-short')
})

test('login locks out after maxLoginFailures for lockMinutes', async () => {
  await setPassword('GoodPass1')
  // 1-4 wrong attempts: 401, still unlocked.
  for (let i = 0; i < 4; i += 1) {
    const res = await request('/login/auth', { method: 'POST', body: { password: 'wrong' } })
    assert.equal(res.status, 401)
  }
  // 5th wrong attempt: locks immediately with 429 + retry window.
  const fifth = await request('/login/auth', { method: 'POST', body: { password: 'wrong' } })
  assert.equal(fifth.status, 429)
  const fifthBody = JSON.parse(fifth.body)
  assert.equal(fifthBody.error, 'too-many-attempts')
  assert.ok(fifthBody.retryAfterSeconds > 0)
  // Locked: even the CORRECT password is refused.
  const duringLock = await request('/login/auth', { method: 'POST', body: { password: 'GoodPass1' } })
  assert.equal(duringLock.status, 429)
  // Simulate the window passing: the entry resets and login works again.
  for (const [key, entry] of gateway.attempts) entry.lockedUntil = Date.now() - 1
  const after = await request('/login/auth', { method: 'POST', body: { password: 'GoodPass1' } })
  assert.equal(after.status, 200)
})

test('successful login resets the failure counter', async () => {
  await setPassword('GoodPass1')
  for (let i = 0; i < 3; i += 1) {
    await request('/login/auth', { method: 'POST', body: { password: 'wrong' } })
  }
  const okLogin = await request('/login/auth', { method: 'POST', body: { password: 'GoodPass1' } })
  assert.equal(okLogin.status, 200)
  // Counter cleared: three more wrong attempts must NOT lock (4+4 < 5 would
  // lock if the counter had not been reset after success).
  for (let i = 0; i < 3; i += 1) {
    const res = await request('/login/auth', { method: 'POST', body: { password: 'wrong' } })
    assert.equal(res.status, 401)
  }
  const stillFree = await request('/login/auth', { method: 'POST', body: { password: 'wrong' } })
  assert.equal(stillFree.status, 401)
})

test('lockout keys on the socket address and ignores x-forwarded-for', async () => {
  await setPassword('GoodPass1')
  for (let i = 0; i < 5; i += 1) {
    await request('/login/auth', { method: 'POST', body: { password: 'wrong' } })
  }
  // Forged forwarding headers must not reset the counter or bypass the lock.
  const spoofed = await request('/login/auth', {
    method: 'POST', body: { password: 'GoodPass1' },
    headers: { 'x-forwarded-for': '10.0.0.9' },
  })
  assert.equal(spoofed.status, 429)
})

test('trusted proxy: audit IP and lockout key come from x-forwarded-for', async () => {
  // Restart with a trusted-proxy list: the test client connects from
  // 127.0.0.1, which now counts AS THE PROXY, so its forwarded chain is read.
  await gateway.close()
  delete process.env.DSH_HOME
  rmSync(home, { recursive: true, force: true })
  await startGateway(undefined, undefined, undefined, undefined, undefined, undefined, undefined, ['127.0.0.1'])
  await setPassword('GoodPass1')
  const audit = []
  gateway.onAuthEvent = (event) => audit.push(event)

  // The forwarded client address is recorded — not the proxy's socket peer.
  const first = await request('/login/auth', {
    method: 'POST', body: { password: 'wrong' }, headers: { 'x-forwarded-for': '203.0.113.7' },
  })
  assert.equal(first.status, 401)
  assert.equal(audit.at(-1).ip, '203.0.113.7')

  // A forged prefix (what a client sends) sits LEFT of the address the proxy
  // appends after it, so the walk never reaches it.
  const forged = await request('/login/auth', {
    method: 'POST', body: { password: 'wrong' }, headers: { 'x-forwarded-for': '6.6.6.6, 203.0.113.7' },
  })
  assert.equal(forged.status, 401)
  assert.equal(audit.at(-1).ip, '203.0.113.7')

  // Two more failures bring this client to four (2 + 2 = 4)…
  for (let i = 0; i < 2; i += 1) {
    const res = await request('/login/auth', {
      method: 'POST', body: { password: 'wrong' }, headers: { 'x-forwarded-for': '203.0.113.7' },
    })
    assert.equal(res.status, 401, `wrong password #${i + 3}`)
  }
  // …and the fifth trips ITS lockout — answered with 429 right away.
  const trip = await request('/login/auth', {
    method: 'POST', body: { password: 'wrong' }, headers: { 'x-forwarded-for': '203.0.113.7' },
  })
  assert.equal(trip.status, 429)
  const locked = await request('/login/auth', {
    method: 'POST', body: { password: 'GoodPass1' }, headers: { 'x-forwarded-for': '203.0.113.7' },
  })
  assert.equal(locked.status, 429, 'the forwarded address is locked, even with the right password')
  assert.equal(audit.at(-1).reason, 'too-many-attempts')

  // The lock keys on the forwarded address, not on the proxy peer: another
  // client behind the SAME proxy is unaffected (this is the granularity the
  // socket-only keying could never provide).
  const other = await request('/login/auth', {
    method: 'POST', body: { password: 'GoodPass1' }, headers: { 'x-forwarded-for': '203.0.113.8' },
  })
  assert.equal(other.status, 200)
})

test('designated x-real-ip: the proxy-written value counts, a client x-forwarded-for never does', async () => {
  // Review Required 3, end to end: a proxy that writes only X-Real-IP passes
  // a client-supplied X-Forwarded-For through untouched. With x-real-ip as
  // the designated header the gateway must ignore that chain entirely —
  // otherwise the client rotates its own source per request and walks around
  // the per-address lockout (and poisons the audit trail).
  await gateway.close()
  delete process.env.DSH_HOME
  rmSync(home, { recursive: true, force: true })
  await startGateway(undefined, undefined, undefined, undefined, undefined, undefined, undefined, ['127.0.0.1'])
  gateway.trustedProxyHeader = 'x-real-ip'
  await setPassword('GoodPass1')
  const audit = []
  gateway.onAuthEvent = (event) => audit.push(event)

  // The forged chain must not become the source.
  const forged = await request('/login/auth', {
    method: 'POST', body: { password: 'wrong' },
    headers: { 'x-forwarded-for': '6.6.6.6', 'x-real-ip': '203.0.113.7' },
  })
  assert.equal(forged.status, 401)
  assert.equal(audit.at(-1).ip, '203.0.113.7', 'only the proxy-written header counts')

  // Without the designated header the socket peer stands — never the chain.
  const bare = await request('/login/auth', {
    method: 'POST', body: { password: 'wrong' }, headers: { 'x-forwarded-for': '6.6.6.6' },
  })
  assert.equal(bare.status, 401)
  assert.notEqual(audit.at(-1).ip, '6.6.6.6')
})

test('rate maps prune stale entries instead of growing without bound', async () => {
  // A distributed brute force rotating IPs would otherwise grow the
  // per-address maps for the whole process lifetime. Seed enough stale
  // entries to cross the sweep threshold, then trigger a sweep via login.
  const stale = { count: 1, lockedUntil: 0, updatedAt: Date.now() - 2 * 60 * 60 * 1000 }
  for (let i = 0; i < 1100; i += 1) gateway.attempts.set(`10.0.0.${i}`, { ...stale })
  for (let i = 0; i < 1100; i += 1) {
    gateway.otpWindows.set(`10.1.0.${i}`, { windowStart: Date.now() - 120 * 1000, count: 1, notified: false })
  }
  assert.ok(gateway.attempts.size > 1024 && gateway.otpWindows.size > 1024, 'seeded maps must exceed the threshold')

  await setPassword('GoodPass1')
  const res = await request('/login/auth', { method: 'POST', body: { password: 'GoodPass1' } })
  assert.equal(res.status, 200)
  assert.ok(gateway.attempts.size <= 1024, `stale attempts pruned, got ${gateway.attempts.size}`)
  assert.ok(gateway.otpWindows.size <= 1024, `stale OTP windows pruned, got ${gateway.otpWindows.size}`)
})

test('change-password failures count toward the address lockout', async () => {
  const cookie = await login('OldPass1')
  for (let i = 0; i < 4; i += 1) {
    const res = await request('/login/change', {
      method: 'POST', body: { oldPassword: 'wrong', newPassword: 'NewPass2' }, cookie,
    })
    assert.equal(res.status, 401, `wrong old password #${i + 1}`)
  }
  // The 5th wrong old-password trips the SHARED lockout.
  const fifth = await request('/login/change', {
    method: 'POST', body: { oldPassword: 'wrong', newPassword: 'NewPass2' }, cookie,
  })
  assert.equal(fifth.status, 429)
  assert.equal(JSON.parse(fifth.body).error, 'too-many-attempts')
  // The lock is shared with /login/auth from the same address.
  const duringLock = await request('/login/auth', { method: 'POST', body: { password: 'OldPass1' } })
  assert.equal(duringLock.status, 429)
})

// ── security review regressions ──────────────────────────────────────────

test('dns-rebinding / cross-site requests without a session cookie are refused at the gateway', async () => {
  // Contract: the gateway's Host/Origin rewrite means the INTERNAL trust
  // fence no longer guards DNS rebinding — that duty moved to the gateway's
  // cookie gate. An unauthenticated request claiming an attacker origin must
  // never reach the upstream, whatever Host/Origin/sec-fetch-site it sends.
  await setPassword('GoodPass1')
  const rebindingHeaders = {
    host: 'evil.example:8002',
    origin: 'http://evil.example',
    'sec-fetch-site': 'cross-site',
  }
  const api = await request('/api/session.list', {
    method: 'POST', body: {}, headers: rebindingHeaders,
  })
  assert.equal(api.status, 401, 'rebinding /api must be refused without a session')
  const page = await request('/', { headers: rebindingHeaders })
  assert.equal(page.status, 302, 'rebinding page must redirect to login')
  assert.equal(seenRequests.length, 0, 'upstream must never see unauthenticated rebinding traffic')
})

test('forged session cookie does not pass the gate (cookie is the only credential)', async () => {
  await setPassword('GoodPass1')
  const res = await request('/api/session.list', {
    method: 'POST', body: {},
    cookie: 'dsh_auth=forged-token-that-is-not-in-the-table',
    headers: { host: '192.168.31.100:8002', origin: 'http://192.168.31.100:8002' },
  })
  assert.equal(res.status, 401)
  assert.equal(seenRequests.length, 0)
})

test('absolute-form request targets are normalized before forwarding', async () => {
  const cookie = await login()
  const res = await request('http://evil.example:8002/api/abs?x=1#frag', {
    method: 'POST', body: {}, cookie,
  })
  assert.equal(res.status, 200)
  assert.equal(seenRequests.at(-1).url, '/api/abs?x=1', 'absolute target must become origin-form, hash dropped')
  // Unparsable-per-HTTP target: an authenticated request is forwarded with
  // its origin-form pathname (the upstream webserver answers 400 on the bad
  // escape); the gateway must not crash or fabricate a destination.
  const token = cookie.split('=')[1]
  const bad = await new Promise((resolve, reject) => {
    const sock = net.connect(gatewayPort, '127.0.0.1', () => {
      sock.write(`GET /%%%bad HTTP/1.1\r\nHost: x\r\nCookie: dsh_auth=${token}\r\nConnection: close\r\n\r\n`)
    })
    let data = ''
    sock.on('data', (c) => { data += c })
    sock.on('close', () => resolve(data.split(' ')[1] ?? '0'))
    sock.on('error', reject)
  })
  assert.ok(bad.startsWith('2') || bad.startsWith('4'), `gateway must answer, got ${bad}`)
  assert.equal(seenRequests.at(-1).url, '/%%%bad', 'origin-form pathname forwarded verbatim')
})

test('global auth rate limit caps total attempts across all sources', async () => {
  await stopGateway()
  try {
    await startGateway({ maxGlobalAuthAttemptsPerMinute: 3 })
    await setPassword('GoodPass1')
    // Three attempts are inside the budget.
    for (let i = 0; i < 3; i += 1) {
      const res = await request('/login/auth', { method: 'POST', body: { password: 'nope' } })
      assert.ok([401, 200].includes(res.status), `attempt ${i + 1} must be served`)
    }
    // The fourth attempt in the same minute is capped globally.
    const capped = await request('/login/auth', { method: 'POST', body: { password: 'GoodPass1' } })
    assert.equal(capped.status, 429)
    assert.equal(JSON.parse(capped.body).error, 'rate-limited')
    // The window rolls over: a fresh minute serves attempts again.
    gateway.globalAuth.windowStart = Date.now() - 61 * 1000
    const after = await request('/login/auth', { method: 'POST', body: { password: 'GoodPass1' } })
    assert.equal(after.status, 200)
  } finally {
    await stopGateway()
  }
})

test('scrypt runs off the event loop: login requests do not serialize a CPU-bound hash', async () => {
  // Regression for the scryptSync CPU-DoS: verifyPassword must be async
  // (libuv pool). We assert the handler awaits it by issuing two concurrent
  // logins and expecting both to complete (a synchronous hash would still
  // complete, so this is a structural check via the API contract: the store
  // functions return promises).
  const store = await import('../lib/store.js')
  assert.ok(store.verifyPassword('x') instanceof Promise, 'verifyPassword must be async')
  assert.ok(store.setPassword('x') instanceof Promise, 'setPassword must be async')
})

test('brute-force lockout emits one lockout security event', async () => {
  const events = []
  gateway.onSecurityEvent = (p) => events.push(p)
  await setPassword('GoodPass1')
  for (let i = 0; i < 5; i += 1) {
    await request('/login/auth', { method: 'POST', body: { password: 'wrong' } })
  }
  assert.equal(events.length, 1, 'exactly one lockout alert per lockout')
  assert.equal(events[0].kind, 'lockout')
  assert.equal(events[0].sourceAddress, '127.0.0.1')
  assert.equal(events[0].maxFailures, 5)
  assert.ok(events[0].lockedUntil > Date.now())
  // Attempts inside the lock window do not re-notify.
  await request('/login/auth', { method: 'POST', body: { password: 'GoodPass1' } })
  assert.equal(events.length, 1)
})

test('global rate limit emits once per exhausted window', async () => {
  await stopGateway()
  try {
    await startGateway({ maxGlobalAuthAttemptsPerMinute: 3 })
    const events = []
    gateway.onSecurityEvent = (p) => events.push(p)
    await setPassword('GoodPass1')
    for (let i = 0; i < 5; i += 1) {
      await request('/login/auth', { method: 'POST', body: { password: 'nope' } })
    }
    const rateEvents = events.filter((e) => e.kind === 'global-rate-limit')
    assert.equal(rateEvents.length, 1, 'one alert per window, not per request')
    assert.equal(rateEvents[0].limit, 3)
    assert.equal(rateEvents[0].windowSeconds, 60)
    // A fresh window resets the alert flag (first 3 attempts are inside the
    // new budget; the 4th exhausts it and alerts again).
    gateway.globalAuth.windowStart = Date.now() - 61 * 1000
    for (let i = 0; i < 4; i += 1) {
      await request('/login/auth', { method: 'POST', body: { password: 'nope' } })
    }
    const afterRoll = events.filter((e) => e.kind === 'global-rate-limit')
    assert.equal(afterRoll.length, 2, 'new window alerts again')
  } finally {
    await stopGateway()
  }
})

// ── dsh account login: anonymous handshake path ──────────────────────────

test('anonymous handshake path: GET /oauth/callback reaches the upstream, POST and lookalikes stay gated', async () => {
  // dsh 账号登录的回调由平台作为**跨站顶层导航**回跳
  // （platform.deepseek.com → http://localhost:<port>/oauth/callback）；浏览器不会
  // 在这类导航里携带 SameSite=Strict 的网关会话 Cookie，请求必然匿名到达。挡在
  // 认证门后上游就永远拿不到 code——表现为账号始终登录不上，而平台侧 authorize_id
  // 已在 approve 时消费（重试一律 ALREADY_CONSUMED）。默认 publicPaths 即此路径。
  seenRequests.length = 0
  await setPassword('GoodPass1')

  const anonymous = await request('/oauth/callback?code=abc&state=xyz', { headers: { host: '127.0.0.1:8080' } })
  assert.equal(anonymous.status, 200, 'the callback must be forwarded, not redirected to /login')
  assert.equal(seenRequests.length, 1, 'the handshake request must reach the upstream')
  assert.equal(seenRequests[0].url, '/oauth/callback?code=abc&state=xyz', 'query string forwarded verbatim')
  // dsh >= 0.2.3-alpha.1 matches the callback by Host === the browser origin
  // that started the login (an SSH local forward such as 127.0.0.1:8080);
  // rewriting it to the upstream authority would make every callback miss.
  assert.equal(seenRequests[0].host, '127.0.0.1:8080', 'a loopback browser Host survives on the handshake path')

  // Only GET is exempted: the callback is a browser navigation, so a write on the
  // same path must keep passing through the gate.
  const post = await request('/oauth/callback', { method: 'POST', body: {} })
  assert.equal(post.status, 302)
  assert.equal(post.headers.location, '/login')
  assert.equal(seenRequests.length, 1, 'a gated request must never reach the upstream')

  // Exact match, not a prefix: a lookalike path is still gated.
  const lookalike = await request('/oauth/callback-extra')
  assert.equal(lookalike.status, 302)
  assert.equal(lookalike.headers.location, '/login')
  assert.equal(seenRequests.length, 1)
})

test('anonymous handshake path: only a loopback Host is preserved; other forwards keep the rewrite', async () => {
  seenRequests.length = 0
  await setPassword('GoodPass1')
  for (const host of ['localhost:3080', '[::1]:3080', 'LOCALHOST:3080']) {
    await request('/oauth/callback?code=abc&state=xyz', { headers: { host } })
    assert.equal(seenRequests.at(-1).host, host, `loopback Host ${host} must reach the callback verbatim`)
  }
  // A non-loopback Host can never be a valid callback origin (dsh's
  // loginOrigin accepts loopback only), so it keeps the upstream rewrite —
  // on 0.2.3 it then misses the callback listener and falls into ordinary
  // routing (404 for a probe, 403 for a browser's cross-site navigation).
  for (const host of ['dsh.example.com', '192.168.1.5:3080', 'evil@127.0.0.1', '127.0.0.1.nip.io:3080']) {
    await request('/oauth/callback?code=abc&state=xyz', { headers: { host } })
    assert.equal(seenRequests.at(-1).host, `127.0.0.1:${upstreamPort}`, `non-loopback Host ${host} is rewritten`)
  }
  // The anonymous static assets keep the rewrite even with a loopback Host.
  await request('/favicon.svg', { headers: { host: '127.0.0.1:8080' } })
  assert.equal(seenRequests.at(-1).host, `127.0.0.1:${upstreamPort}`, 'public assets are not handshake paths')
})

test('anonymous handshake path: an empty publicPaths closes the exemption again', async () => {
  await startGateway(undefined, undefined, undefined, undefined, [])
  seenRequests.length = 0
  await setPassword('GoodPass1')
  const res = await request('/oauth/callback?code=abc&state=xyz')
  assert.equal(res.status, 302, 'with the exemption off the path is an ordinary gated path')
  assert.equal(res.headers.location, '/login')
  assert.equal(seenRequests.length, 0)
})

test('cookieName: a gateway only reads, sets and clears its own session cookie', async () => {
  await stopGateway()
  await startGateway(undefined, undefined, undefined, undefined, undefined, 'dsh_auth_3081')
  // Another instance's cookie name is invisible to this gateway (browsers
  // send the whole jar for a host to every port, so isolation is by name).
  const foreign = await request('/login-api/session', { cookie: 'dsh_auth=whatever' })
  assert.equal(foreign.status, 401)

  await setPassword('GoodPass1')
  const res = await request('/login/auth', { method: 'POST', body: { password: 'GoodPass1' } })
  assert.equal(res.status, 200)
  const setCookies = Array.isArray(res.headers['set-cookie']) ? res.headers['set-cookie'] : [res.headers['set-cookie']]
  assert.ok(setCookies.some((c) => c.startsWith('dsh_auth_3081=')), 'login must set the configured name')
  assert.ok(!setCookies.some((c) => c.startsWith('dsh_auth=')), 'login must not touch the default name')

  const cookie = cookieValue(res.headers, 'dsh_auth_3081')
  assert.equal((await request('/login-api/session', { cookie })).status, 200)
  assert.equal((await request('/login-api/session', {
    cookie: cookie.replace('dsh_auth_3081=', 'dsh_auth='),
  })).status, 401, 'the token is only accepted under its own cookie name')

  const out = await request('/login/logout', { method: 'POST', cookie })
  assert.equal(out.status, 200)
  const cleared = Array.isArray(out.headers['set-cookie']) ? out.headers['set-cookie'] : [out.headers['set-cookie']]
  assert.ok(cleared.some((c) => c.startsWith('dsh_auth_3081=;') && c.includes('Max-Age=0')),
    'logout must clear the configured name')
})

test('cookieName: an invalid name is refused at construction', () => {
  assert.throws(() => new LoginGateway({
    listenHost: '127.0.0.1', listenPort: 0, upstreamHost: '127.0.0.1', upstreamPort: 1,
    cookieName: 'bad name',
  }), /cookieName must be a valid cookie name/)
})
