/**
 * Cordis plugin contract test: reproduces what the vendored loader actually
 * does with a plugin module, so the package cannot silently drift out of
 * contract:
 *
 *   - loader normalize: exports.default ?? exports (vendor/loader normalize)
 *   - plugin object: apply function, name, inject, Config (vendor/cordis
 *     registry.ts / fiber.ts resolveConfig: Config['~standard'].validate)
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import net from 'node:net'
import vm from 'node:vm'
import * as mod from '../index.js'
import { buildLanTrustScript } from '../lib/lan-trust-script.js'
import { setPassword } from '../lib/store.js'

const CORDIS_SERVICES = Symbol.for('cordis.services')

test('module satisfies the Cordis plugin contract', () => {
  // Loader normalize step (vendor/loader/src/index.ts): prefer default export.
  const plugin = mod.default ?? mod
  assert.equal(typeof plugin.apply, 'function', 'plugin must have an apply function')
  assert.equal(plugin.name, 'dsh-auth-gateway')
  assert.ok(Array.isArray(plugin.inject), 'inject must be declared')
  assert.ok(plugin.inject.includes('webServer'), 'webServer must be injected')
  assert.ok(plugin.inject.includes('credentials'), 'credentials must be injected (upstream browser-auth secret source)')
  assert.ok(plugin.inject.includes('settings'), 'settings must be injected (page language source)')
  // Connection orders the gateway after it, so the upstream-auth mode is
  // settled at apply time (docs/zh/adr/0001). The registry itself must NOT be
  // a hard inject: dsh <= 0.2.2 never provides it and the gateway would
  // never start there.
  assert.ok(plugin.inject.includes('connection'), 'connection must be injected')
  assert.ok(!plugin.inject.includes('connection:authentication'), 'the 0.2.3-only registry must stay optional')
  assert.ok(!plugin.inject.includes('connection.authentication'), 'the legacy registry key must stay optional too')
  assert.equal(plugin.Config['~standard'].version, 1, 'Config must be a Standard Schema v1 validator')
})

test('dsh compatibility is declared through engines.dsh only', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(manifest.engines?.dsh, '>=0.1.5-rc.2')
  assert.equal(manifest.engines?.node, '>=20', 'the Node engine must stay alongside the DSH range')
  for (const field of ['peerDependencies', 'peerDependenciesMeta']) {
    const dshPeers = Object.keys(manifest[field] ?? {}).filter(name => /^@deepseek-ai\/dsh(?:$|-)/.test(name))
    assert.deepEqual(dshPeers, [], `${field} must not duplicate the engines.dsh rule`)
  }
})

test('named exports mirror the default export', () => {
  assert.equal(mod.name, 'dsh-auth-gateway')
  assert.equal(typeof mod.apply, 'function')
  assert.ok(Array.isArray(mod.inject))
  assert.equal(mod.Config, mod.default.Config)
})

test('resolveConfig step validates before apply (fiber semantics)', () => {
  const config = pluginConfig({ listenPort: 4321 })
  assert.equal(config.listenPort, 4321)
  assert.equal(config.listenHost, '0.0.0.0', 'defaults must be filled')
  const bad = pluginConfig({ listenPort: 99999 })
  assert.equal(bad, undefined, 'invalid config must be rejected')
})

test('index transform injects self-contained globals and the minimal LAN trust bootstrap', async () => {
  const capture = await captureIndexTransform()
  try {
    const loaderScript = `<script>(() => {
const pendingQueue = []
window.__ModuleLoader__={
  mode:"queue",
  pendingQueue,
  load(registration){pendingQueue.push(registration)},
  create(){
    const live = []
    this.mode = "live"
    this.load = (registration) => { live.push(registration) }
    for (const registration of pendingQueue.splice(0)) this.load(registration)
    return live
  }
}
})()</script>`
    const preload = '<script src="/plugins/@deepseek-ai/dsh-client-modules/client.js?rev=test"></script>'
    const html = `<!doctype html><html><head>${loaderScript}${preload}</head><body></body></html>`
    const transformed = capture.transform(html)

    // The transform must keep the randomUUID polyfill and basePath global.
    assert.ok(transformed.includes('crypto.randomUUID'), 'the randomUUID polyfill is retained')
    assert.ok(transformed.includes('__dshAuthGatewayBasePath__'),
      'the transform publishes the gateway basePath global for the client panel')

    // LAN trust bootstrap: exactly one additional inline script. It may wrap
    // the module loader ONLY to intercept the connection registration; it
    // must not break the polyfill ordering or add further scripts.
    const before = (html.match(/<script>/g) || []).length
    const after = (transformed.match(/<script>/g) || []).length
    assert.equal(after, before + 2,
      'exactly two injected inline scripts: polyfill + LAN trust bootstrap')
    assert.ok(transformed.includes('__dshAuthGatewayTrustedLoopbackBootstrap__'),
      'the LAN trust bootstrap is present')
    assert.equal(transformed.indexOf('crypto.randomUUID') < transformed.indexOf(preload),
      true, 'the polyfill still lands before parser-preloaded bundles')
    // The LAN trust bootstrap must sit AFTER the loader definition so
    // `window.__ModuleLoader__` exists in queue mode when it runs.
    assert.ok(transformed.indexOf('__dshAuthGatewayTrustedLoopbackBootstrap__') > transformed.indexOf('window.__ModuleLoader__='),
      'the LAN trust bootstrap runs after the loader bootstrap')

    // A loader-less page still gets the polyfill, identically every time.
    const noLoaderHtml = '<html><head><title>x</title></head><body></body></html>'
    assert.equal(capture.transform(noLoaderHtml), capture.transform(noLoaderHtml))
  } finally {
    await capture.cleanup()
  }
})

test('LAN trust prefers the Cordis service host and captures connection without reading ctx.reflect', () => {
  const registry = provideRegistry()
  const originalProvide = registry.provide
  const connection = { isLoopback: false }
  const other = { kind: 'other' }
  const otherCheck = () => true
  let reflectReads = 0
  const originalCtxProvide = function provide(name, value, ...rest) { return registry.provide(name, value, ...rest) }
  const ctx = {
    [CORDIS_SERVICES]: registry,
    get reflect() { reflectReads += 1; throw new Error('legacy alias must not be read') },
    provide: originalCtxProvide,
  }
  const { moduleExports } = loadLanTrustRegistration(lanTrustCode(), connectionRegistration((scope) => [
    scope.provide('other', other, otherCheck),
    scope.provide('connection', connection),
  ]))
  const results = moduleExports.apply(ctx)
  assert.deepEqual(registry.calls.map(({ name, value }) => [name, value]), [['other', other], ['connection', connection]],
    'non-connection registrations must pass through and connection must reach the original provide')
  assert.ok(registry.calls.every(({ receiver }) => receiver === registry),
    'provide must be called with the shared registry as its receiver')
  assert.deepEqual(results, ['provided:other', 'provided:connection'],
    'the original provide return values must pass through')
  assert.deepEqual(registry.calls[0].args, [otherCheck],
    'all provide arguments, including the availability check, must pass through')
  assert.deepEqual(registry.calls[1].args, [])
  assert.equal(ctx.provide, originalCtxProvide, 'ctx.provide must never be rewritten')
  assert.equal(registry.provide, originalProvide, 'the original provide must be restored')
  assert.equal(Object.hasOwn(registry, 'provide'), false, 'the inherited provide must not leave an own-property remnant')
  assert.equal(reflectReads, 0, 'the symbol host must win without touching the deprecated alias')
  assert.deepEqual(Object.getOwnPropertyDescriptor(connection, 'isLoopback'), {
    value: true, writable: true, configurable: true, enumerable: true,
  }, 'the captured handle must carry a synchronous data property, not the second-layer getter')
})

test('LAN trust preserves the bound mixin receiver for every provide call', () => {
  // Real Cordis exposes ctx.provide as a bound mixin accessor. Model that
  // binding so a wrapper that forwards with `services` (or drops `this`)
  // is distinguishable from one that preserves the caller's receiver.
  const registry = provideRegistry()
  const connection = { isLoopback: false }
  const other = { kind: 'other' }
  const connectionCaller = { name: 'connection-caller' }
  const otherCaller = { name: 'other-caller' }
  const contextFor = (caller) => ({
    [CORDIS_SERVICES]: registry,
    get provide() { return registry.provide.bind(caller) },
  })
  const connectionCtx = contextFor(connectionCaller)
  const otherCtx = contextFor(otherCaller)
  const { moduleExports } = loadLanTrustRegistration(lanTrustCode(), connectionRegistration((scope) => {
    scope.provide('connection', connection)
    otherCtx.provide('other', other)
  }))
  moduleExports.apply(connectionCtx)
  assert.deepEqual(registry.calls.map(({ name, receiver }) => [name, receiver]), [
    ['connection', connectionCaller],
    ['other', otherCaller],
  ], 'the original provide must run with each caller\'s bound receiver, not the shared registry')
  assert.equal(connection.isLoopback, true)
})

test('LAN trust falls back to ctx.reflect on hosts without the Cordis symbol host', () => {
  const registry = provideRegistry()
  const originalProvide = registry.provide
  const connection = { isLoopback: false }
  const originalCtxProvide = function provide(name, value) { return registry.provide(name, value) }
  const ctx = {
    get [CORDIS_SERVICES]() { throw new Error('symbol host unavailable') },
    reflect: registry,
    provide: originalCtxProvide,
  }
  const { moduleExports } = loadLanTrustRegistration(lanTrustCode(), connectionRegistration((scope) => (
    scope.provide('connection', connection)
  )))
  assert.equal(moduleExports.apply(ctx), 'provided:connection', 'the original provide return value must pass through')
  assert.equal(registry.calls.length, 1, 'the legacy alias must still forward provide')
  assert.equal(registry.calls[0].receiver, registry, 'the legacy alias must preserve the registry receiver')
  assert.equal(ctx.provide, originalCtxProvide, 'ctx.provide must never be rewritten')
  assert.equal(registry.provide, originalProvide, 'the original provide must be restored')
  assert.equal(Object.hasOwn(registry, 'provide'), false, 'the inherited provide must not leave an own-property remnant')
  assert.equal(connection.isLoopback, true, 'the legacy path must still flip the connection handle')
})

test('LAN trust falls back when the Cordis symbol host has no usable provide', () => {
  const registry = provideRegistry()
  const originalProvide = registry.provide
  const connection = { isLoopback: false }
  const ctx = {
    [CORDIS_SERVICES]: { provide: null },
    reflect: registry,
    provide(name, value) { return registry.provide(name, value) },
  }
  const { moduleExports } = loadLanTrustRegistration(lanTrustCode(), connectionRegistration((scope) => (
    scope.provide('connection', connection)
  )))
  assert.equal(moduleExports.apply(ctx), 'provided:connection')
  assert.equal(registry.calls.length, 1, 'the fallback must take over an unusable symbol host')
  assert.equal(registry.provide, originalProvide, 'the original provide must be restored')
  assert.equal(Object.hasOwn(registry, 'provide'), false)
  assert.equal(connection.isLoopback, true)
})

test('LAN trust falls back when the Cordis symbol host provide cannot be replaced', () => {
  const locked = { calls: [] }
  const lockedProvide = function provide() { locked.calls.push(arguments) }
  Object.defineProperty(locked, 'provide', {
    value: lockedProvide, writable: false, configurable: false, enumerable: true,
  })
  const registry = provideRegistry()
  const originalProvide = registry.provide
  const connection = { isLoopback: false }
  const ctx = {
    [CORDIS_SERVICES]: locked,
    reflect: registry,
    provide(name, value, ...rest) { return registry.provide(name, value, ...rest) },
  }
  const { moduleExports } = loadLanTrustRegistration(lanTrustCode(), connectionRegistration((scope) => (
    scope.provide('connection', connection)
  )))
  assert.equal(moduleExports.apply(ctx), 'provided:connection')
  assert.equal(locked.provide, lockedProvide, 'the read-only symbol host must stay untouched')
  assert.equal(locked.calls.length, 0)
  assert.equal(registry.calls.length, 1, 'the legacy host must take over after the symbol host refuses replacement')
  assert.equal(registry.provide, originalProvide, 'the fallback registry must be restored')
  assert.equal(connection.isLoopback, true)
})

test('LAN trust prefers the symbol host when both service hosts exist', () => {
  const symbolRegistry = provideRegistry()
  const reflectRegistry = provideRegistry()
  const symbolProvide = symbolRegistry.provide
  const reflectProvide = reflectRegistry.provide
  const connection = { isLoopback: false }
  let symbolReads = 0
  let reflectReads = 0
  const originalCtxProvide = function provide(name, value) { return symbolRegistry.provide(name, value) }
  const ctx = {
    get [CORDIS_SERVICES]() { symbolReads += 1; return symbolRegistry },
    get reflect() { reflectReads += 1; return reflectRegistry },
    provide: originalCtxProvide,
  }
  const { moduleExports } = loadLanTrustRegistration(lanTrustCode(), connectionRegistration((scope) => {
    scope.provide('connection', connection)
  }))
  moduleExports.apply(ctx)
  assert.equal(symbolReads, 1, 'the symbol host is probed once per wrapped apply')
  assert.equal(reflectReads, 0, 'the fallback is not read when the symbol host works')
  assert.equal(ctx.provide, originalCtxProvide, 'ctx.provide must never be rewritten')
  assert.equal(symbolRegistry.provide, symbolProvide)
  assert.equal(Object.hasOwn(symbolRegistry, 'provide'), false)
  assert.equal(reflectRegistry.provide, reflectProvide, 'the fallback registry must stay untouched')
  assert.equal(reflectRegistry.calls.length, 0)
  assert.equal(connection.isLoopback, true)
})

test('LAN trust degrades silently when neither service host is available', () => {
  const connection = { isLoopback: false }
  const calls = []
  const originalCtxProvide = function provide(name, value) { calls.push([name, value]) }
  const ctx = {
    get [CORDIS_SERVICES]() { throw new Error('symbol host unavailable') },
    get reflect() { throw new Error('legacy alias unavailable') },
    provide: originalCtxProvide,
  }
  const { moduleExports } = loadLanTrustRegistration(lanTrustCode(), connectionRegistration((scope) => {
    scope.provide('connection', connection)
  }))
  assert.doesNotThrow(() => moduleExports.apply(ctx))
  assert.deepEqual(calls, [['connection', connection]], 'connection must still receive the original provide')
  assert.equal(ctx.provide, originalCtxProvide, 'ctx.provide must never be rewritten')
  assert.equal(connection.isLoopback, false, 'without a shared registry the handle stays untrusted')
})

test('LAN trust leaves non-connection registrations untouched', () => {
  const originalFactory = () => ({ apply: () => 'untouched' })
  const registration = { id: 'some-other-plugin/client', factory: originalFactory }
  loadLanTrustRegistration(lanTrustCode(), registration)
  assert.equal(registration.factory, originalFactory, 'only the connection registration may be wrapped')
  assert.equal(registration.factory().apply(), 'untouched')
})

test('LAN trust restores the original provide when connection apply throws', () => {
  const registry = provideRegistry()
  const originalProvide = registry.provide
  const connection = { isLoopback: false }
  const originalCtxProvide = function provide(name, value) { return registry.provide(name, value) }
  const ctx = {
    [CORDIS_SERVICES]: registry,
    provide: originalCtxProvide,
  }
  const { moduleExports } = loadLanTrustRegistration(lanTrustCode(), connectionRegistration((scope) => {
    scope.provide('connection', connection)
    throw new Error('connection apply failed')
  }))
  assert.throws(() => moduleExports.apply(ctx), /connection apply failed/)
  assert.equal(ctx.provide, originalCtxProvide, 'ctx.provide must never be rewritten')
  assert.equal(registry.provide, originalProvide, 'the shared registry must not stay wrapped after a throw')
  assert.equal(Object.hasOwn(registry, 'provide'), false, 'a thrown apply must not leave an own-property remnant')
})

test('LAN trust restores an own provide property without deleting it', () => {
  const registry = provideRegistry({ ownProvide: true })
  const originalProvide = registry.provide
  const connection = { isLoopback: false }
  const ctx = {
    [CORDIS_SERVICES]: registry,
    provide(name, value) { return registry.provide(name, value) },
  }
  const { moduleExports } = loadLanTrustRegistration(lanTrustCode(), connectionRegistration((scope) => (
    scope.provide('connection', connection)
  )))
  assert.equal(moduleExports.apply(ctx), 'provided:connection')
  assert.equal(Object.hasOwn(registry, 'provide'), true, 'an own provide property must remain own')
  assert.equal(registry.provide, originalProvide, 'the original own provide function must be restored')
  assert.equal(connection.isLoopback, true)
})

function lanTrustCode() {
  const html = buildLanTrustScript()
  assert.ok(html.startsWith('<script>') && html.endsWith('</script>'))
  return html.slice('<script>'.length, -'</script>'.length)
}

function provideRegistry({ ownProvide = false } = {}) {
  const calls = []
  const provide = function provide(name, value, ...rest) {
    calls.push({ name, value, args: rest, receiver: this })
    return `provided:${name}`
  }
  const registry = ownProvide ? { calls, provide } : Object.create({ provide })
  if (!ownProvide) registry.calls = calls
  return registry
}

function connectionRegistration(apply) {
  return {
    id: '@deepseek-ai/dsh-client-connection',
    factory() { return { apply } },
  }
}

function loadLanTrustRegistration(code, registration) {
  const pending = []
  const loader = {
    mode: 'queue',
    load(entry) { pending.push(entry) },
    create() {
      const live = []
      this.mode = 'live'
      this.load = (entry) => { live.push(entry) }
      for (const entry of pending.splice(0)) this.load(entry)
      return live
    },
  }
  const sandbox = { __ModuleLoader__: loader, console }
  vm.createContext(sandbox)
  vm.runInContext(code, sandbox)
  loader.load(registration)
  return { moduleExports: registration.factory(), loader }
}

test('index transform publishes the configured basePath for sub-path deployments', async () => {
  const capture = await captureIndexTransform({ basePath: '/dsh' })
  try {
    const html = '<!doctype html><html><head><title>x</title></head><body></body></html>'
    const transformed = capture.transform(html)
    assert.ok(transformed.includes('window.__dshAuthGatewayBasePath__="/dsh"'),
      'the basePath global must carry the configured sub-path prefix')
  } finally {
    await capture.cleanup()
  }
})

test('gateway pages follow the settings service locale through the plugin wiring', async () => {
  // No Accept-Language header: only a correct index.js → localePreference →
  // page-render chain can produce the English page.
  const capture = await captureIndexTransform({}, {
    describe: () => [{ ns: 'locale', value: { preference: 'en' } }],
  })
  try {
    const res = await fetch(`http://127.0.0.1:${capture.listenPort}/login`)
    const body = await res.text()
    assert.equal(res.status, 200)
    assert.ok(body.includes('Sign in'), 'settings-service preference must reach page rendering')
    assert.ok(!body.includes('请输入访问密码'), 'preference: en must override the zh fallback')
  } finally {
    await capture.cleanup()
  }
})

test('the console URL line prefers an operator-declared --public-url', async () => {
  // The bundle patch forwards ctx.webStartup.publicUrl to web-app, which feeds
  // the same value into its runtime context and DSH_WEB_URL. The gateway's own
  // line must agree with them, or the console and the agent disagree about
  // where this deployment lives.
  const logged = []
  const capture = await captureIndexTransform({}, { describe: () => [] },
    { webStartup: { publicUrl: 'https://dsh.example.com/dsh/' }, logSink: logged })
  try {
    assert.ok(logged.some((line) => line.includes('https://dsh.example.com/dsh/')),
      `the declared public URL must be printed, got: ${logged.join(' | ')}`)
    assert.ok(!logged.some((line) => line.startsWith('dsh web: http://127.0.0.1:')),
      'the loopback URL must not be printed when a public URL is declared')
  } finally {
    await capture.cleanup()
  }
})

test('the console URL line falls back to the loopback address without --public-url', async () => {
  const logged = []
  const capture = await captureIndexTransform({}, { describe: () => [] }, { logSink: logged })
  try {
    assert.ok(logged.some((line) => line.startsWith(`dsh web: http://127.0.0.1:${capture.listenPort}`)),
      `the loopback URL must be printed, got: ${logged.join(' | ')}`)
  } finally {
    await capture.cleanup()
  }
})

test('dsh >= 0.2.3: a present registry selects provider mode and never reads the dsh secret', async () => {
  const providers = []
  const capture = await captureIndexTransform({}, { describe: () => [] }, {
    registry: {
      register: (provider) => {
        providers.push(provider)
        return () => { providers.splice(providers.indexOf(provider), 1) }
      },
    },
  })
  try {
    assert.equal(capture.children.length, 1, 'the provider is registered from one child plugin')
    assert.deepEqual(capture.children[0].inject, ['connection', 'connection:authentication'])
    assert.equal(providers.length, 1)
    assert.ok(!capture.readKeys.includes('client-connection/browser-session'),
      `provider mode must not read the dsh browser-session secret, read: ${capture.readKeys.join(', ')}`)
    assert.ok(capture.readKeys.includes('dsh-auth-gateway/cookie-name'),
      'startup must read the panel cookie-name override before constructing the gateway')
    assert.ok(capture.infos.some((line) => line.includes('官方认证提供者')), capture.infos.join(' | '))
    // The registration belongs to the child scope (ConnectionAuthentication
    // resolves `this.ctx` to the calling scope), so unloading the gateway
    // must withdraw it — see ADR-0001.
    await capture.disposeChildScopes()
    assert.equal(providers.length, 0, 'disposing the child scope withdraws the provider')
  } finally {
    await capture.cleanup()
  }
})

test('startup applies a persisted panel cookie-name override to login cookies', async () => {
  const capture = await captureIndexTransform({}, { describe: () => [] }, {
    credentialRecords: {
      'dsh-auth-gateway/cookie-name': { kind: 'grant', payload: { name: 'panel_auth', generation: 1 } },
    },
  })
  try {
    const res = await fetch(`http://127.0.0.1:${capture.listenPort}/login/auth`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'GoodPass1' }),
    })
    assert.equal(res.status, 200)
    const cookie = res.headers.get('set-cookie') ?? ''
    assert.ok(cookie.startsWith('panel_auth='), `login must issue the panel cookie name, got: ${cookie}`)
    assert.ok(!cookie.startsWith('dsh_auth='), 'the deployment cookie name must not be issued')
  } finally {
    await capture.cleanup()
  }
})

test('legacy dsh: dot registry key and ctx.plugin fallback still register the provider', async () => {
  const providers = []
  const capture = await captureIndexTransform({}, { describe: () => [] }, {
    registryKey: 'connection.authentication',
    use: false,
    registry: {
      register: (provider) => {
        providers.push(provider)
        return () => { providers.splice(providers.indexOf(provider), 1) }
      },
    },
  })
  try {
    assert.equal(capture.children.length, 1)
    assert.deepEqual(capture.children[0].inject, ['connection', 'connection.authentication'])
    assert.equal(providers.length, 1)
    await capture.disposeChildScopes()
    assert.equal(providers.length, 0, 'disposing the child scope withdraws the provider')
  } finally {
    await capture.cleanup()
  }
})

test('dsh <= 0.2.2: no registry keeps the cookie-minting fallback', async () => {
  const capture = await captureIndexTransform()
  try {
    assert.equal(capture.children.length, 0, 'no provider child plugin without the registry')
    assert.ok(capture.readKeys.includes('client-connection/browser-session'),
      'the fallback warms the browser-session secret cache')
    assert.ok(capture.infos.some((line) => line.includes('回退路径')), capture.infos.join(' | '))
  } finally {
    await capture.cleanup()
  }
})

async function captureIndexTransform(extraConfig = {}, settings = { describe: () => [] }, {
  webStartup,
  logSink,
  registry,
  credentialRecords = {},
  registryKey = 'connection:authentication',
  use = true,
} = {}) {
  const home = mkdtempSync(join(tmpdir(), 'dsh-auth-gateway-contract-'))
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
  await setPassword('GoodPass1')

  const taps = []
  const disposers = []
  const warnings = []
  const infos = []
  const readKeys = []
  const children = []
  const childScopeDisposers = []
  // Services a real Cordis Context resolves through get(); the plugin reads
  // webStartup that way (the patch row declares inject: [webStartup]), and
  // probes the dsh >= 0.2.3 provider registry (`connection:authentication`,
  // or the legacy `connection.authentication` on older hosts) the same way.
  const services = {
    settings,
    ...webStartup === undefined ? {} : { webStartup },
    ...registry === undefined ? {} : { [registryKey]: registry },
  }
  const startChild = (def) => {
    children.push(def)
    const scopeEffects = []
    const scope = {
      connection: { createPeer: (options) => ({ options, signal: new AbortController().signal }) },
      [registryKey]: {
        register(provider) {
          const dispose = registry.register(provider)
          scopeEffects.push(dispose)
          return dispose
        },
      },
    }
    def.apply(scope)
    childScopeDisposers.push(async () => {
      for (const dispose of scopeEffects.splice(0).reverse()) await dispose()
    })
  }
  const ctx = {
    get: (name) => services[name],
    webServer: {
      host: '127.0.0.1',
      tapIndex(transform) {
        taps.push(transform)
        return () => {}
      },
    },
    // The official record service (upstream browser-session secret + the
    // cookieSecure panel override). An empty store exercises the mint path
    // with no secret known.
    credentials: {
      readRecord: async (key) => { readKeys.push(key); return credentialRecords[key] },
      modifyRecord: async () => {},
      deleteRecord: async () => {},
    },
    // The official settings service; tests pass one exposing a locale
    // preference to exercise the page-language wiring end to end.
    settings,
    logger: {
      warn(format, ...args) {
        warnings.push([format, ...args].join(' '))
      },
      info(format, ...args) {
        infos.push([format, ...args].join(' '))
      },
    },
    emit() {},
    // Child plugins (the provider registration): run apply against a scope
    // holding the injected services, as Cordis does once they are available.
    // `connection:authentication.register` (or the legacy dot key) ties the
    // registration to that scope (ConnectionAuthentication resolves `this.ctx`
    // to the calling scope through the service tracker), so
    // `disposeChildScopes()` models the gateway unloading instead of only
    // collecting the definition.
    plugin(def) { startChild(def) },
    ...use ? { use(def) { startChild(def) } } : {},
    effect(factory) {
      const dispose = factory()
      disposers.push(dispose)
      return dispose
    },
  }
  if (!use) {
    // Old Cordis throws on reading an undeclared context property.
    Object.defineProperty(ctx, 'use', {
      get() { throw new Error('cannot get property "use" without inject') },
    })
  }

  const listenPort = await availablePort()
  const originalLog = console.log
  // Quiet by default; a caller that wants the startup lines passes logSink.
  console.log = logSink === undefined ? () => {} : (...args) => { logSink.push(args.join(' ')) }
  try {
    await mod.apply(ctx, {
      listenHost: '127.0.0.1',
      listenPort,
      upstreamHost: '127.0.0.1',
      upstreamPort: 9,
      ...extraConfig,
    })
  } catch (error) {
    await cleanup()
    throw error
  } finally {
    console.log = originalLog
  }

  assert.equal(taps.length, 1, 'plugin installs exactly one index transform')
  return {
    transform: taps[0],
    warnings,
    infos,
    readKeys,
    children,
    listenPort,
    cleanup,
    /** Unload every child scope the plugin created (models Cordis disposal). */
    disposeChildScopes: async () => {
      for (const dispose of childScopeDisposers.splice(0).reverse()) await dispose()
    },
  }

  async function cleanup() {
    for (const dispose of disposers.reverse()) {
      if (typeof dispose === 'function') await dispose()
    }
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    rmSync(home, { recursive: true, force: true })
  }
}

function availablePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port
      server.close((error) => {
        if (error) reject(error)
        else resolve(port)
      })
    })
  })
}

function pluginConfig(raw) {
  const plugin = mod.default ?? mod
  const result = plugin.Config['~standard'].validate(raw)
  return result.value
}
