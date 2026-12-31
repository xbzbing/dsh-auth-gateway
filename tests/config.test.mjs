/**
 * Config schema tests: Standard Schema v1 contract — defaults filled on
 * success, precise issues on failure, so the Loader fails loud.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Config } from '../lib/config.js'

const validate = (value) => Config['~standard'].validate(value)

test('schema shape is Standard Schema v1', () => {
  assert.equal(Config['~standard'].version, 1)
  assert.equal(typeof Config['~standard'].validate, 'function')
})

test('undefined/null config gets defaults', () => {
  assert.deepEqual(validate(undefined), {
    value: {
      basePath: '/',
      cookieName: 'dsh_auth',
      listenHost: '0.0.0.0', listenPort: 3080, upstreamHost: '127.0.0.1', upstreamPort: 3081,
      minPasswordLength: 8, requireMixedCase: true, requireSpecial: true, maxLoginFailures: 5, lockMinutes: 5, maxGlobalAuthAttemptsPerMinute: 60, maxOtpAttemptsPerMinute: 10,
      otpIssuer: 'dsh-auth-gateway', otpPeriod: 30, otpDigits: 6, otpWindow: 1, backupCodeCount: 10, backupCodeLength: 8,
      updateCheck: false,
      sessionPersistence: false,
      cookieSecure: 'auto',
      publicPaths: ['/oauth/callback'],
      apiPrefixes: [],
      trustedProxies: [],
      trustedProxyHeader: 'x-forwarded-for',
    },
  })
  assert.deepEqual(validate(null), validate(undefined))
})

test('partial config keeps defaults for omitted fields', () => {
  const result = validate({ listenPort: 4000 })
  assert.deepEqual(result, {
    value: {
      basePath: '/',
      cookieName: 'dsh_auth',
      listenHost: '0.0.0.0', listenPort: 4000, upstreamHost: '127.0.0.1', upstreamPort: 3081,
      minPasswordLength: 8, requireMixedCase: true, requireSpecial: true, maxLoginFailures: 5, lockMinutes: 5, maxGlobalAuthAttemptsPerMinute: 60, maxOtpAttemptsPerMinute: 10,
      otpIssuer: 'dsh-auth-gateway', otpPeriod: 30, otpDigits: 6, otpWindow: 1, backupCodeCount: 10, backupCodeLength: 8,
      updateCheck: false,
      sessionPersistence: false,
      cookieSecure: 'auto',
      publicPaths: ['/oauth/callback'],
      apiPrefixes: [],
      trustedProxies: [],
      trustedProxyHeader: 'x-forwarded-for',
    },
  })
})

test('unknown configuration fields are rejected', () => {
  const result = validate({ otpEnabled: true })
  assert.ok(result.issues)
  assert.equal(result.issues[0].path[0], 'otpEnabled')
})

test('updateCheck must be a boolean and is OFF by default', () => {
  assert.equal(validate({ updateCheck: true }).value.updateCheck, true)
  assert.equal(validate({ updateCheck: false }).value.updateCheck, false)
  // Default off is the privacy contract: a fresh install makes no outbound
  // request until someone asks for one (the panel's button, or this switch).
  assert.equal(validate({}).value.updateCheck, false, 'the automatic check is off by default')
  for (const bad of ['true', 0, 1, null]) {
    const result = validate({ updateCheck: bad })
    assert.ok(result.issues, `updateCheck ${String(bad)} must be rejected`)
    assert.equal(result.issues[0].path[0], 'updateCheck')
  }
})

test('sessionPersistence must be a boolean and is OFF by default', () => {
  // Default off is the security contract: an existing deployment must not
  // start writing 30-day login tickets to disk because it upgraded the plugin.
  assert.equal(validate({}).value.sessionPersistence, false, 'persistence is off by default')
  assert.equal(validate({ sessionPersistence: true }).value.sessionPersistence, true)
  assert.equal(validate({ sessionPersistence: false }).value.sessionPersistence, false)
  for (const bad of ['true', 0, 1, null]) {
    const result = validate({ sessionPersistence: bad })
    assert.ok(result.issues, `sessionPersistence ${String(bad)} must be rejected`)
    assert.equal(result.issues[0].path[0], 'sessionPersistence')
  }
})

test('cookieSecure is three-state: auto (default), true, false', () => {
  // Default is 'auto' — byte-for-byte today's plain-HTTP behavior, with the
  // Secure attribute arming itself once the connection is TLS (see
  // lib/auth.js requestIsSecure).
  assert.equal(validate({}).value.cookieSecure, 'auto')
  assert.equal(validate({ cookieSecure: 'auto' }).value.cookieSecure, 'auto')
  assert.equal(validate({ cookieSecure: true }).value.cookieSecure, true)
  assert.equal(validate({ cookieSecure: false }).value.cookieSecure, false)
  // Lookalikes and null are rejected, not coerced: a typo must not silently
  // pin the attribute either way.
  for (const bad of ['true', 'false', 'on', 'https', 1, 0, null]) {
    const result = validate({ cookieSecure: bad })
    assert.ok(result.issues, `cookieSecure ${String(bad)} must be rejected`)
    assert.equal(result.issues[0].path[0], 'cookieSecure')
  }
})

test('cookieName: default dsh_auth, valid token names accepted, invalid rejected', () => {
  assert.equal(validate({}).value.cookieName, 'dsh_auth')
  for (const good of ['dsh_auth_3081', 'auth.v2', 'a-b_c', 'GatewayID', 'app__Host-session', '__HostID']) {
    const result = validate({ cookieName: good })
    assert.equal(result.value?.cookieName, good, `cookieName ${good} must be accepted`)
  }
  for (const bad of [
    '', 'a b', 'a;b', 'x'.repeat(129), 42, null,
    '__Host-dsh_auth', '__host-id', '__HOST-Http-id', '__Secure-dsh_auth', '__sEcUrE-id', '__Http-id', '__hTtP-id',
  ]) {
    const result = validate({ cookieName: bad })
    assert.ok(result.issues, `cookieName ${String(bad)} must be rejected`)
    assert.equal(result.issues[0].path[0], 'cookieName')
  }
})

test('invalid ports are rejected with a path', () => {
  for (const bad of [0, 65536, -1, '3080', 30.5, NaN]) {
    const result = validate({ listenPort: bad })
    assert.ok(result.issues, `listenPort ${String(bad)} must fail`)
    assert.equal(result.issues[0].path[0], 'listenPort')
    assert.ok(result.issues[0].message.includes('port'))
  }
})

test('invalid hosts are rejected', () => {
  for (const bad of ['', 42, null]) {
    const result = validate({ upstreamHost: bad })
    assert.ok(result.issues, `upstreamHost ${String(bad)} must fail`)
    assert.equal(result.issues[0].path[0], 'upstreamHost')
  }
})

test('non-object config is rejected', () => {
  for (const bad of ['x', 1, [], true]) {
    const result = validate(bad)
    assert.ok(result.issues, `${JSON.stringify(bad)} must fail`)
  }
})

test('policy fields are validated', () => {
  assert.deepEqual(validate({ minPasswordLength: 12 }).value.minPasswordLength, 12)
  assert.ok(validate({ minPasswordLength: 3 }).issues, 'min 4')
  assert.ok(validate({ minPasswordLength: '8' }).issues, 'must be integer')
  assert.equal(validate({ requireMixedCase: false }).value.requireMixedCase, false)
  assert.ok(validate({ requireMixedCase: 'yes' }).issues)
  assert.equal(validate({ requireSpecial: false }).value.requireSpecial, false)
  assert.ok(validate({ requireSpecial: 'yes' }).issues)
  assert.equal(validate({ maxLoginFailures: 3 }).value.maxLoginFailures, 3)
  assert.ok(validate({ maxLoginFailures: 0 }).issues)
  assert.equal(validate({ lockMinutes: 10 }).value.lockMinutes, 10)
  assert.ok(validate({ lockMinutes: 0 }).issues)
})

test('OTP fields are validated', () => {
  // otpIssuer
  assert.equal(validate({ otpIssuer: 'my-app' }).value.otpIssuer, 'my-app')
  assert.ok(validate({ otpIssuer: '' }).issues)
  assert.ok(validate({ otpIssuer: 123 }).issues)
  assert.equal(validate({ otpPeriod: 60 }).value.otpPeriod, 60)
  assert.ok(validate({ otpPeriod: 5 }).issues, 'min 10')
  assert.ok(validate({ otpPeriod: 150 }).issues, 'max 120')
  assert.ok(validate({ otpPeriod: '30' }).issues, 'must be integer')
  
  // otpDigits
  assert.equal(validate({ otpDigits: 8 }).value.otpDigits, 8)
  assert.ok(validate({ otpDigits: 3 }).issues, 'min 4')
  assert.ok(validate({ otpDigits: 11 }).issues, 'max 10')
  assert.ok(validate({ otpDigits: '6' }).issues, 'must be integer')
  
  // otpWindow
  assert.equal(validate({ otpWindow: 2 }).value.otpWindow, 2)
  assert.ok(validate({ otpWindow: -1 }).issues, 'min 0')
  assert.ok(validate({ otpWindow: 6 }).issues, 'max 5')
  assert.ok(validate({ otpWindow: '1' }).issues, 'must be integer')
  
  // backupCodeCount
  assert.equal(validate({ backupCodeCount: 15 }).value.backupCodeCount, 15)
  assert.ok(validate({ backupCodeCount: 4 }).issues, 'min 5')
  assert.ok(validate({ backupCodeCount: 21 }).issues, 'max 20')
  assert.ok(validate({ backupCodeCount: '10' }).issues, 'must be integer')
  
  // backupCodeLength
  assert.equal(validate({ backupCodeLength: 10 }).value.backupCodeLength, 10)
  assert.ok(validate({ backupCodeLength: 5 }).issues, 'min 6')
  assert.ok(validate({ backupCodeLength: 13 }).issues, 'max 12')
  assert.ok(validate({ backupCodeLength: '8' }).issues, 'must be integer')
})

test('schema defaults match createGateway defaults (no silent divergence)', async () => {
  // The gateway is always constructed from schema-validated config in
  // production, so createGateway's `?? fallback` values are dead code unless
  // they agree with the schema defaults. Guard the whole surface.
  const { createGateway } = await import('../lib/gateway.js')
  const schema = validate(undefined).value
  const gw = createGateway(undefined)
  const policyKeys = [
    'minPasswordLength', 'requireMixedCase', 'requireSpecial',
    'maxLoginFailures', 'lockMinutes',
    'maxGlobalAuthAttemptsPerMinute', 'maxOtpAttemptsPerMinute',
  ]
  const otpKeys = [
    'otpIssuer', 'otpPeriod', 'otpDigits', 'otpWindow', 'backupCodeCount', 'backupCodeLength',
  ]
  for (const key of policyKeys) {
    assert.equal(schema[key], gw.policy[key], `policy default mismatch: ${key}`)
  }
  for (const key of otpKeys) {
    assert.equal(schema[key], gw.otp[key], `otp default mismatch: ${key}`)
  }
  assert.deepEqual(gw.publicPaths, schema.publicPaths, 'publicPaths default mismatch')
  assert.deepEqual(gw.apiPrefixes, schema.apiPrefixes, 'apiPrefixes default mismatch')
})

test('createGateway keeps the string form and fails loud on an unusable exemption', async () => {
  const { createGateway } = await import('../lib/gateway.js')
  // A direct caller gets the same comma-separated-string semantics as the
  // schema validator instead of silently losing the exemption to an
  // Array.isArray check.
  assert.deepEqual(createGateway({ publicPaths: '/a, /b' }).publicPaths, ['/a', '/b'])
  assert.deepEqual(createGateway({ publicPaths: ['/x'] }).publicPaths, ['/x'])
  assert.deepEqual(createGateway(undefined).publicPaths, ['/oauth/callback'])
  assert.deepEqual(createGateway({ publicPaths: '' }).publicPaths, [], 'an empty string closes the exemption')
  // A trailing '*' is a PREFIX match in the route table and a reserved entry
  // breaks a documented contract: the constructor refuses both rather than
  // silently dropping them (a dropped exemption makes account login stall at
  // "waiting for sign-in" with nothing to explain it).
  assert.throws(() => createGateway({ publicPaths: ['/oauth/*'] }), /not a valid exemption/)
  assert.throws(() => createGateway({ publicPaths: ['/'] }), /not a valid exemption/)
  assert.throws(() => createGateway({ publicPaths: ['/api/x'] }), /not a valid exemption/)
  assert.throws(() => createGateway({ publicPaths: ['/index.html'] }), /not a valid exemption/)
})

test('apiPrefixes: schema, factory and constructor normalize the same inputs', async () => {
  const { createGateway, LoginGateway } = await import('../lib/gateway.js')
  for (const [apiPrefixes, expected] of [
    [undefined, []], [[], []],
    [[' /wallpaper-engine/ ', '/dsh-automation', '/wallpaper-engine'], ['/wallpaper-engine', '/dsh-automation']],
    ['/wallpaper-engine, /dsh-automation/ , /wallpaper-engine/', ['/wallpaper-engine', '/dsh-automation']],
  ]) {
    const config = { apiPrefixes }
    assert.deepEqual(validate(config).value?.apiPrefixes, expected)
    assert.deepEqual(createGateway(config).apiPrefixes, expected)
    assert.deepEqual(new LoginGateway(config).apiPrefixes, expected)
  }
})

test('apiPrefixes: all entry points reject malformed values rather than dropping them', async () => {
  const { createGateway, LoginGateway } = await import('../lib/gateway.js')
  for (const apiPrefixes of [
    null, 42, false, {}, '', ' ', '/a,', ',/a', '/a, ,/b',
    ['/'], ['wallpaper'], ['/wallpaper?x=1'], ['/wallpaper/*'], ['/a b'], ['/a//b'], ['/a/../b'],
    ['/a<b>'], ['/a"b'], [''], ['/x', ' '], [42], [null], 'no/slash',
  ]) {
    const config = { apiPrefixes }
    const label = JSON.stringify(apiPrefixes)
    const issue = validate(config).issues?.[0]
    assert.deepEqual(issue?.path, ['apiPrefixes'], label)
    assert.match(issue.message, /apiPrefixes/, label)
    assert.throws(() => createGateway(config), { message: issue.message }, label)
    assert.throws(() => new LoginGateway(config), { message: issue.message }, label)
  }
})

test('trustedProxies: schema, factory and constructor normalize the same inputs', async () => {
  const { createGateway, LoginGateway } = await import('../lib/gateway.js')
  for (const [trustedProxies, expected] of [
    [undefined, []], [[], []],
    [['127.0.0.1', '::1'], ['127.0.0.1', '::1']],
    ['127.0.0.1, ::1', ['127.0.0.1', '::1']],
    // CIDR (Docker/LAN ranges) and the loopback shorthand are first-class rules.
    [['172.20.0.0/16', 'loopback'], ['172.20.0.0/16', 'loopback']],
    ['172.20.5.7/16\nloopback', ['172.20.0.0/16', 'loopback']],
    // Canonical dedupe: the mapped spelling is the same address.
    [['127.0.0.1', '::ffff:127.0.0.1'], ['127.0.0.1']],
  ]) {
    const config = { trustedProxies }
    assert.deepEqual(validate(config).value?.trustedProxies, expected, JSON.stringify(trustedProxies))
    assert.deepEqual(createGateway(config).trustedProxies, expected, JSON.stringify(trustedProxies))
    assert.deepEqual(new LoginGateway(config).trustedProxies, expected, JSON.stringify(trustedProxies))
  }
})

test('trustedProxies: only IP literals are accepted (a typo must fail loud)', async () => {
  const { createGateway, LoginGateway } = await import('../lib/gateway.js')
  for (const trustedProxies of [
    'localhost', ['localhost'], ['10.0.0.0/33'], ['1.2.3'], ['999.1.1.1'],
    ['127.0.0.1', 'evil'], [''], [[]], 42, false, {},
  ]) {
    const config = { trustedProxies }
    const label = JSON.stringify(trustedProxies)
    const issue = validate(config).issues?.[0]
    assert.deepEqual(issue?.path, ['trustedProxies'], label)
    assert.match(issue.message, /trustedProxies/, label)
    assert.throws(() => createGateway(config), { message: issue.message }, label)
    assert.throws(() => new LoginGateway(config), { message: issue.message }, label)
  }
})

test('trustedProxyHeader: only the two designated headers, applied at every entry point', async () => {
  const { createGateway, LoginGateway } = await import('../lib/gateway.js')
  for (const [trustedProxyHeader, expected] of [
    [undefined, 'x-forwarded-for'], [null, 'x-forwarded-for'],
    ['x-forwarded-for', 'x-forwarded-for'], ['x-real-ip', 'x-real-ip'],
    ['X-Real-IP', 'x-real-ip'],
  ]) {
    const config = { trustedProxyHeader }
    assert.deepEqual(validate(config).value?.trustedProxyHeader, expected, JSON.stringify(trustedProxyHeader))
    assert.equal(createGateway(config).trustedProxyHeader, expected)
    assert.equal(new LoginGateway(config).trustedProxyHeader, expected)
  }
  for (const bad of ['forwarded', 'x-real-ip, x-forwarded-for', '', 42, true, ['x-real-ip']]) {
    const config = { trustedProxyHeader: bad }
    const issue = validate(config).issues?.[0]
    assert.deepEqual(issue?.path, ['trustedProxyHeader'], JSON.stringify(bad))
    assert.match(issue.message, /trustedProxyHeader/)
    assert.throws(() => createGateway(config), { message: issue.message }, JSON.stringify(bad))
  }
})

test('trustedProxies: schema and gateway agree on every rule (no validate-then-throw)', async () => {
  // Regression (review Required 2): a rule the schema accepted but the
  // constructor rejected used to make Config.validate pass while the plugin
  // failed to start. Whatever the schema normalizes MUST be re-normalizable
  // by the gateway, and whatever it rejects must be rejected the same way.
  const { createGateway, LoginGateway } = await import('../lib/gateway.js')
  for (const raw of [
    ['0:0:0:0:0:ffff:7f00:1'],
    ['0:0:0:0:0:ffff:7f00:1/32'],
    ['172.20.5.7/16'],
    ['loopback'],
  ]) {
    const config = { trustedProxies: raw }
    const normalized = validate(config).value?.trustedProxies
    assert.ok(Array.isArray(normalized), JSON.stringify(raw))
    assert.deepEqual(createGateway(config).trustedProxies, normalized, JSON.stringify(raw))
    assert.deepEqual(new LoginGateway(config).trustedProxies, normalized, JSON.stringify(raw))
  }
  // Rejected at the schema level, with the SAME message direct callers get.
  for (const raw of [['0:0:0:0:0:ffff:7f00:0/104'], ['localhost']]) {
    const config = { trustedProxies: raw }
    const issue = validate(config).issues?.[0]
    assert.ok(issue, JSON.stringify(raw))
    assert.throws(() => createGateway(config), { message: issue.message }, JSON.stringify(raw))
    assert.throws(() => new LoginGateway(config), { message: issue.message }, JSON.stringify(raw))
  }
})

test('publicPaths: exact absolute paths only, duplicates collapse, [] turns the exemption off', () => {
  assert.deepEqual(
    validate({ publicPaths: ['/oauth/callback', '/dsh/authorized'] }).value.publicPaths,
    ['/oauth/callback', '/dsh/authorized'],
  )
  // A comma-separated string is accepted too: a profile patch reads better on one line.
  assert.deepEqual(
    validate({ publicPaths: '/oauth/callback, /dsh/authorized' }).value.publicPaths,
    ['/oauth/callback', '/dsh/authorized'],
  )
  assert.deepEqual(validate({ publicPaths: ['/x', '/x'] }).value.publicPaths, ['/x'], 'duplicates collapse')
  assert.deepEqual(validate({ publicPaths: [] }).value.publicPaths, [], 'empty list is legal (exemption off)')
  // The exemption surface must stay enumerable, so wildcards, query strings,
  // relative paths and HTML-breakout characters are refused at load.
  for (const bad of [
    ['oauth/callback'], ['/oauth/callback?code=x'], ['/oauth/*'], ['/a b'], ['/a<b>'], ['/a"b'],
    ['//evil.com'], ['/x/..'], [''], [42], 42, 'not/a/path',
  ]) {
    const result = validate({ publicPaths: bad })
    assert.ok(result.issues, `publicPaths ${JSON.stringify(bad)} must be rejected`)
    assert.equal(result.issues[0].path[0], 'publicPaths')
  }
})

test('publicPaths: gateway-owned and already-public paths are reserved (fail loud, not silently shadowed)', () => {
  // An entry for any of these either does nothing — the built-in route wins the
  // first-match lookup, so the exemption is silently ineffective (or, for a
  // POST-only row like /login/auth, becomes an active anonymous GET) — or
  // breaks a contract the gateway documents: a bare '/' (or its alias
  // '/index.html') must 302 page paths to the login page, '/api*' must answer
  // 401, and '/connect' is the launch-token exchange that mints a session.
  // Refusing them at load keeps the exempted surface enumerable and auditable.
  for (const reserved of [
    '/', '/index.html', '/api', '/api/remote.mux', '/connect', '/login', '/login/auth', '/login-api/settings',
    '/otp/setup', '/onboarding', '/onboarding/password', '/assets/index-abc.js',
    '/manifest.webmanifest', '/favicon.svg',
  ]) {
    const result = validate({ publicPaths: [reserved] })
    assert.ok(result.issues, `publicPaths ${JSON.stringify(reserved)} must be rejected as reserved`)
    assert.equal(result.issues[0].path[0], 'publicPaths')
  }
  // Lookalikes are not reserved: the check is segment-boundary aware, so a path
  // that merely starts with the same letters stays configurable.
  for (const allowed of ['/oauth/callback', '/apix', '/loginx', '/assets-extra/thing', '/onboarding-extra']) {
    assert.deepEqual(validate({ publicPaths: [allowed] }).value.publicPaths, [allowed],
      `publicPaths ${JSON.stringify(allowed)} must stay configurable`)
  }
})

test('basePath accepts normal sub-paths and rejects breakout characters', () => {
  for (const good of ['/', '/dsh', '/dsh/v2', '/a-b_c.d~e', '/api/x']) {
    const result = validate({ basePath: good })
    assert.ok(result.value, `basePath ${good} must be accepted`)
    assert.equal(result.value.basePath, good)
  }
  // Quotes/angle brackets could break out of embedded page scripts or hrefs;
  // whitespace and `//` break routing or redirect targets.
  for (const bad of ['/a<b>c', '/a"b', '/a\\b', '/a b', '//evil.com', '/dsh//x', '/../x', '/x/..']) {
    const result = validate({ basePath: bad })
    assert.ok(result.issues, `basePath ${JSON.stringify(bad)} must be rejected`)
  }
  for (const bad of ['dsh', '', 'http://x', 'x/']) {
    const result = validate({ basePath: bad })
    assert.ok(result.issues, `basePath ${JSON.stringify(bad)} must be rejected`)
  }
})
