/**
 * Client bundle contract test: executes the built client bundle
 * (client/index.js, generated from client/src/index.jsx by `npm run build:client`)
 * under a mock of dsh's client loader, and asserts the contract dsh relies on:
 *
 *   - the bundle is a window.__ModuleLoader__.load({ id, factory }) registration
 *   - the factory returns { apply, inject } (plugin client contract)
 *   - inject declares only services apply() actually uses ('slots')
 *   - apply() registers the "认证设置" settings.section slot with an inject
 *     face delivering the gateway `api` to the component props
 *   - apply() registers the plugins.detail.section guide, which renders only
 *     on this plugin's own detail pages
 *   - the component takes no ctx prop (ctx belongs to the apply world only)
 *   - react and slots stay external requires (not inlined)
 *
 * This guards against the bundle drifting out of contract (e.g. after a
 * hand-edit or a bad build).
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { isValidCookieName, cookieNameChangeAction } from '../client/src/cookie-name.js'

const code = readFileSync(new URL('../client/index.js', import.meta.url), 'utf8')
const source = readFileSync(new URL('../client/src/index.jsx', import.meta.url), 'utf8')

/** Extract one brace-balanced function/block starting at `marker`. */
function functionBlock(text, marker) {
  const start = text.indexOf(marker)
  assert.ok(start !== -1, `missing ${marker}`)
  let depth = 0
  const open = text.indexOf('{', start)
  for (let i = open; i < text.length; i++) {
    if (text[i] === '{') depth++
    else if (text[i] === '}') {
      depth--
      if (depth === 0) return text.slice(start, i + 1)
    }
  }
  assert.fail(`unbalanced block ${marker}`)
}

function loadBundle() {
  let handoff = null
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load: (h) => { handoff = h },
      },
    },
    location: { hostname: '127.0.0.1' },
    require: (spec) => {
      if (spec === 'react') return { useState: () => [], useEffect: () => {}, Fragment: 'fragment' }
      if (spec === 'react/jsx-runtime') return { jsx: () => ({}), jsxs: () => ({}), Fragment: 'fragment' }
      if (spec === '@deepseek-ai/dsh-client-ui-slots') return {}
      throw new Error('unexpected require: ' + spec)
    },
    Object,
    Symbol,
    console,
  }
  vm.createContext(sandbox)
  vm.runInContext(code, sandbox)
  assert.ok(handoff, 'bundle must call window.__ModuleLoader__.load')
  return handoff
}

test('the panel guards the security writes against double submits and stale state', () => {
  const card = readFileSync(new URL('../client/src/session-persistence-card.jsx', import.meta.url), 'utf8')
  const dialog = readFileSync(new URL('../client/src/session-persistence-dialog.jsx', import.meta.url), 'utf8')
  // The switch only opens a dialog: the card must not carry the password form
  // itself, or a change could be applied without the explicit confirmation.
  assert.ok(!card.includes('type="password"'), 'the card must not render the confirmation form')
  assert.ok(dialog.includes('role="dialog"') && dialog.includes('aria-modal="true"'),
    'the confirmation is a real modal dialog')
  assert.ok(dialog.includes("event.key === 'Escape'"), 'Escape closes the dialog')
  // A repeated Enter/click during the scrypt + record write would POST twice:
  // two record writes and a second wrong-password attempt.
  assert.ok(source.includes('if (persistSaving || persistTarget === null || persistPassword.length === 0) return'),
    'the container must refuse a second persistence submit while one is in flight')
  assert.ok(dialog.includes('disabled={saving}'), 'the password field is disabled while saving')
  assert.ok(dialog.includes('!saving && password.length > 0'), 'Enter must obey the in-flight rule')
  // A non-durable sign-out leaves a dead session behind; the panel must not
  // keep showing a signed-in card with a clickable sign-out.
  assert.ok(source.includes('signOutFailed'), 'the panel renders a terminal sign-out state')
  assert.ok(code.includes('signOutFailed'), 'the built bundle carries the terminal state')
  // Disabling 2FA revokes every session server-side; the panel must follow the
  // redirect instead of pretending the session still works.
  assert.ok(source.includes('data.sessionRevoked === true'), 'the panel follows the OTP-disable revocation')
  assert.ok(source.includes("'onboarding-required': 'onboarding'"), 'the onboarding refusal has its own message')
})

test('client bundle registers with the dsh loader and exports the plugin contract', () => {
  const handoff = loadBundle()
  assert.equal(handoff.id, 'dsh-auth-gateway')
  const mod = handoff.factory(requireStub)
  assert.equal(typeof mod.apply, 'function', 'client exports must include apply')
  assert.ok(Array.isArray(mod.inject), 'client exports must include inject')
})

test('inject declares only services apply() actually uses', () => {
  const handoff = loadBundle()
  const mod = handoff.factory(requireStub)
  // Spread into a host-realm array: the VM realm's Array prototype differs,
  // which trips deepStrictEqual's prototype check.
  assert.deepEqual([...mod.inject], ['slots', 'locale', 'connection'])
})

test('LAN trust installs a permanent getter on the connection handle (official seam only)', () => {
  const handoff = loadBundle()
  const mod = handoff.factory(requireStub)
  const seen = []
  const connection = { isLoopback: false }
  const ctx = {
    slots: {
      inject: () => {},
      register: () => ({}),
    },
    locale: {
      register: () => {},
      bind: () => (key) => '[' + key + ']',
    },
    get connection() { seen.push('get'); return connection },
  }
  // Simulate the LAN case: hostname is not loopback in this VM realm? The
  // sandbox pins 127.0.0.1, so use a dedicated LAN-flavoured sandbox below.
  let handoff2 = null
  const lanSandbox = {
    window: { __ModuleLoader__: { load: (h) => { handoff2 = h } } },
    location: { hostname: '172.19.0.1' },
    require: (spec) => requireStub(spec),
    Object,
    Symbol,
    console,
  }
  vm.createContext(lanSandbox)
  vm.runInContext(code, lanSandbox)
  const mod2 = handoff2.factory((spec) => requireStub(spec))
  mod2.apply({
    slots: ctx.slots,
    locale: ctx.locale,
    connection,
  })
  assert.equal(seen.length, 0, 'the host-realm probe stays untouched')
  assert.equal(connection.isLoopback, true, 'LAN hostname must yield a trusted getter')
  const descriptor = Object.getOwnPropertyDescriptor(connection, 'isLoopback')
  assert.equal(typeof descriptor.get, 'function', 'isLoopback must be installed as a getter')
  assert.equal(descriptor.get(), true)

  // Loopback access must be a no-op: hostname detection already reports true.
  const plainConnection = { isLoopback: false }
  let handoff3 = null
  const loopSandbox = {
    window: { __ModuleLoader__: { load: (h) => { handoff3 = h } } },
    location: { hostname: '127.0.0.1' },
    require: (spec) => requireStub(spec),
    Object,
    Symbol,
    console,
  }
  vm.createContext(loopSandbox)
  vm.runInContext(code, loopSandbox)
  const mod3 = handoff3.factory((spec) => requireStub(spec))
  mod3.apply({ slots: ctx.slots, locale: ctx.locale, connection: plainConnection })
  assert.equal(plainConnection.isLoopback, false, 'loopback pages keep dsh native state')

  // A missing connection service must not break the panel registration.
  let registered = false
  mod.apply({
    slots: {
      inject: (name, fn) => { fn(); registered = true },
      register: () => ({}),
    },
    locale: { register: () => {}, bind: () => () => '' },
  })
  assert.ok(registered, 'panel still registers without a connection service')
})

test('client apply() registers dictionaries and the settings.section slot', () => {
  const handoff = loadBundle()
  const mod = handoff.factory(requireStub)
  const bySlot = {}
  let currentSlot = null
  let registeredNs = null
  let registeredDicts = null
  const effects = []
  const ctx = {
    effect: (fn, name) => { effects.push({ fn, name }) },
    slots: {
      inject: (name, fn) => { currentSlot = name; try { return fn() } finally { currentSlot = null } },
      register: (def, component) => { bySlot[currentSlot] = { def, component }; return { ...def } },
    },
    locale: {
      register: (ns, dicts) => { registeredNs = ns; registeredDicts = dicts },
      bind: () => (key) => '[' + key + ']',
    },
  }
  mod.apply(ctx)
  assert.ok(bySlot['settings.section'], 'settings.section must be registered')
  const registered = bySlot['settings.section'].def
  const registeredComponent = bySlot['settings.section'].component
  assert.equal(registered.id, 'user-settings')
  assert.equal(registered.locale, 'dsh-auth-gateway', 'slot must declare its locale namespace')

  // Highest official section in dsh 0.1.7 is agent-presets at 20 (source:
  // packages/client/ui-*/src/client/index.ts — account -10, general 0,
  // models 10, plugins 15, agent-presets 20); a third-party section must
  // sort strictly above every shipped one.
  assert.ok(registered.order > 20,
    `settings.section order must sort after official sections, got ${registered.order}`)

  // The registration follows the standard settings.section seam only —
  // no DOM probing, no style injection (the shell renders its own icon).
  assert.ok(!source.includes('MutationObserver'), 'no MutationObserver in the client source')
  assert.ok(!source.includes('NAV_MARKER'), 'no nav-marker DOM patching in the client source')

  // Dictionaries: own namespace, zh source of truth, en key set complete.
  assert.equal(registeredNs, 'dsh-auth-gateway')
  const zhKeys = Object.keys(registeredDicts.zh).sort()
  const enKeys = Object.keys(registeredDicts.en).sort()
  assert.deepEqual(enKeys, zhKeys, 'en dictionary must cover every zh key')

  // The label thunk goes through the bound translator (follows the locale).
  assert.equal(registered.label(), '[nav]')

  // The registration must not declare a locale namespace that is never
  // installed: slots render the `t` seat only for declared locales, and an
  // uninstalled namespace fails loud at render time.
  assert.equal(registered.locale, 'dsh-auth-gateway', 'no uninstalled locale namespace')

  // The inject face must deliver the gateway API to the component props.
  assert.equal(typeof registered.inject, 'function', 'inject face must be a function')
  const props = registered.inject()
  assert.ok(props.api, 'component props must include the api object')
  for (const method of ['getSettings', 'getVersion', 'checkForUpdates', 'enableOtp', 'verifyOtpSetup', 'disableOtp', 'changePassword', 'logout', 'setCookieName', 'resetCookieName']) {
    assert.equal(typeof props.api[method], 'function', `api.${method} must be a function`)
  }
  assert.equal(typeof registeredComponent, 'function', 'register must receive the component')
})

test('detail-page guidance renders only on this plugin\'s own pages', () => {
  // The plugin detail page contributes a guide to Settings -> Authentication
  // Settings through the official plugins.detail.section slot. The entry must
  // render on this plugin's bundle and row pages and stay off every other
  // subject (official plugins list their own pages through `item`).
  const handoff = loadBundle()
  const mod = handoff.factory(requireStub)
  const bySlot = {}
  let currentSlot = null
  mod.apply({
    effect: () => {},
    slots: {
      inject: (name, fn) => { currentSlot = name; try { return fn() } finally { currentSlot = null } },
      register: (def, component) => { bySlot[currentSlot] = { def, component }; return { ...def } },
    },
    locale: { register: () => {}, bind: () => (key) => '[' + key + ']' },
  })
  const guide = bySlot['plugins.detail.section']
  assert.ok(guide, 'plugins.detail.section must be registered')
  assert.equal(guide.def.locale, 'dsh-auth-gateway', 'guide declares the locale namespace for the t seat')
  const render = guide.component
  assert.ok(render({ subject: { kind: 'bundle', pkg: { name: 'dsh-auth-gateway' } } }) !== null,
    'renders on our bundle detail page')
  assert.ok(render({
    subject: { kind: 'row', pkg: { name: 'dsh-auth-gateway' }, row: { rowId: 'dsh-auth-gateway', moduleName: 'dsh-auth-gateway' } },
  }) !== null, 'renders on our row detail page')
  assert.equal(render({ subject: { kind: 'bundle', pkg: { name: 'other-plugin' } } }), null,
    'never renders on another plugin\'s page')
  assert.equal(render({ subject: { kind: 'item', id: 'settings-general' } }), null,
    'never renders on official plugin pages')
})

test('component takes no ctx prop and never fetches directly', () => {
  // ctx belongs to the apply world only — the component signature must be
  // { api, t } (props from the slot inject face + the locale seat), and fetch
  // calls may only live inside apply()'s api factory, never in the component
  // body.
  assert.ok(source.includes('function UserSettingsPanel({ api, t })'),
    'component must receive props (api) and the locale seat (t)')
  assert.ok(!source.includes('function UserSettingsPanel({ ctx })'),
    'component must not receive ctx')
  assert.ok(source.includes("const inject = ['slots', 'locale', 'connection']"), 'inject must declare slots, locale and connection')
  // The settings key the panel reads must match the gateway's
  // /login-api/settings response key (lib/gateway.js #handleGetSettings) —
  // a rename miss here silently shows OTP as disabled.
  assert.ok(source.includes("config?.['dsh-auth-gateway']"),
    'panel must read the dsh-auth-gateway config key')
  // The cookie-Secure card reads the policy field the gateway resolves into
  // that same response (#handleGetSettings `cookieSecure`); a rename on one
  // side would silently show the card as auto forever.
  assert.ok(source.includes('cfg.cookieSecure'),
    'panel must read the cookieSecure policy from the settings response')
  assert.ok(source.includes('cfg.cookieSecureSource'),
    'panel must read where the cookieSecure policy comes from (deployment vs panel)')
  // The gateway's transport-truth field rides at the TOP level of the
  // /login-api/settings response (lib/gateway-panel-api.js `requestSecure`),
  // not inside the config block — a read from cfg would always be undefined.
  assert.ok(source.includes('data.requestSecure'),
    'panel must read the gateway transport signal from the TOP level of the settings response')
  // All panel API calls and redirects must go through the basePath global
  // injected by index.js — root-absolute paths would break sub-path
  // (reverse-proxy) deployments.
  assert.ok(source.includes('__dshAuthGatewayBasePath__'),
    'panel must derive its API base from the injected basePath global')
})

test('cookie-name changes confirm the sign-out, guard double submits and use the basePath', () => {
  const card = readFileSync(new URL('../client/src/cookie-name-card.jsx', import.meta.url), 'utf8')
  const dialog = readFileSync(new URL('../client/src/cookie-name-dialog.jsx', import.meta.url), 'utf8')
  assert.ok(!card.includes('fetch('), 'the card must not send the request itself')
  assert.ok(dialog.includes('role="dialog"') && dialog.includes('aria-modal="true"'),
    'a real name change opens a modal confirmation')
  const onKey = functionBlock(dialog, 'const onKey = (event) =>')
  assert.ok(onKey.includes("event.key === 'Escape'") && onKey.includes('claim(event)'),
    'the key handler claims Escape before the host settings panel sees it')
  assert.ok(onKey.includes("event.key !== 'Tab'") && onKey.includes('first.focus()')
    && onKey.includes('event.shiftKey') && onKey.includes('items.length === 0'),
    'Tab stays trapped in the dialog, including when every button is disabled')
  assert.ok(dialog.includes('addEventListener(\'keydown\', onKey, true)'),
    'the dialog listens in the capture phase')
  assert.ok(dialog.includes('disabled={saving}') && onKey.includes('if (!saving) onCancel()'),
    'the dialog cannot be dismissed while the change is in flight')
  const submit = functionBlock(source, 'async function submitCookieNameChange')
  assert.ok(submit.includes('if (savingCookieName) return'),
    'a repeated click/Enter must not POST twice')
  const confirm = functionBlock(source, 'function confirmCookieNameChange')
  assert.ok(confirm.includes('if (savingCookieName || cookieNameDialog === null) return'),
    'the dialog confirm handler must also refuse a second submit while in flight')
  assert.ok(submit.includes('if (data.changed === true)'),
    'only an actual change triggers the all-devices sign-out message')
  assert.ok(submit.includes("location.href = BASE + '/login'"),
    'the submit handler returns to login through the injected basePath')
  const request = functionBlock(source, 'function requestCookieNameChange')
  assert.ok(request.includes('cookieNameChangeAction'),
    'the click handler validates the draft through the unit-tested helper before opening the dialog')
  assert.ok(source.includes('cfg.cookieName') && source.includes('cfg.cookieNameSource') && source.includes('cfg.cookieNameDeployment'),
    'the panel reads the effective name, its source and the deployment fallback')
  assert.ok(source.includes('setCookieName: async') && source.includes('resetCookieName: async'),
    'the api factory exposes both cookie-name writes')
  assert.ok(code.includes('cookie-name-dialog-title') && code.includes('setCookieName')
    && code.includes('cookieNameChangeAction') && code.includes('epoch-unavailable'),
    'the built bundle carries the dialog, write methods, prevalidation helper and epoch refusal')
})

test('cookie-name client helper rejects invalid drafts before the confirmation', () => {
  for (const name of ['dsh_auth', 'Gateway_Auth_3083', 'a', 'x'.repeat(128)]) {
    assert.equal(isValidCookieName(name), true, `${name} must be accepted`)
  }
  for (const name of ['', ' ', 'a b', 'a;b', '__Host-x', '__secure-x', '__Http-x', 'x'.repeat(129), 42, null]) {
    assert.equal(isValidCookieName(name), false, `${String(name)} must be rejected`)
  }
  const base = { saving: false, source: 'panel', current: 'dsh_auth', deployment: 'dsh_auth', draft: 'dsh_auth' }
  assert.deepEqual(cookieNameChangeAction({ ...base, draft: 'bad name' }), { kind: 'invalid' },
    'an invalid draft must be rejected before any destructive dialog')
  assert.deepEqual(cookieNameChangeAction({ ...base, draft: 'panel_auth' }),
    { kind: 'confirm', name: 'panel_auth', reset: false })
  assert.deepEqual(cookieNameChangeAction({ ...base, saving: true, draft: 'panel_auth' }), { kind: 'ignore' })
  assert.deepEqual(cookieNameChangeAction({ ...base }), { kind: 'ignore' },
    'saving the effective name is a no-op')
  assert.deepEqual(cookieNameChangeAction({ ...base, reset: true }),
    { kind: 'submit', name: 'dsh_auth', reset: true },
    'a redundant override reset applies without a destructive dialog')
  assert.deepEqual(cookieNameChangeAction({ ...base, source: 'deployment', reset: true }), { kind: 'ignore' })
  assert.deepEqual(cookieNameChangeAction({ ...base, current: 'panel_auth', reset: true }),
    { kind: 'confirm', name: 'dsh_auth', reset: true })
})

test('panel api factory exposes the cookie-secure write methods', () => {
  // Regression: the Save / Restore buttons once called api.setCookieSecure /
  // api.resetCookieSecure while the api factory did not define them — clicks
  // failed silently as "网络错误，未保存", and build:check could not catch it
  // because the built bundle reproduced the same missing methods. Pin both
  // the source factory and the built bundle.
  assert.ok(source.includes('setCookieSecure: async'), 'api must expose setCookieSecure')
  assert.ok(source.includes('resetCookieSecure: async'), 'api must expose resetCookieSecure')
  assert.ok(code.includes('setCookieSecure'), 'built bundle must include setCookieSecure')
  assert.ok(code.includes('resetCookieSecure'), 'built bundle must include resetCookieSecure')
})

test('panel api factory and card wire the trusted-proxy editor', () => {
  // Same regression class as the cookie-secure test above: a write method
  // missing from the factory fails every click as a silent "network error"
  // that build:check cannot catch (the bundle reproduces the same gap).
  // Pin both the source factory and the built bundle.
  assert.ok(source.includes('setTrustedProxies: async'), 'api must expose setTrustedProxies')
  assert.ok(source.includes('resetTrustedProxies: async'), 'api must expose resetTrustedProxies')
  assert.ok(code.includes('setTrustedProxies') && code.includes('resetTrustedProxies'),
    'built bundle must include both trusted-proxy writes')
  // The card reads the effective rules, their source, and the socket peer of
  // the settings request — the one address the admin cannot look up anywhere
  // else (it is the proxy in front of the gateway).
  assert.ok(source.includes('cfg.trustedProxies') && source.includes('cfg.trustedProxiesSource')
    && source.includes('cfg.trustedProxiesPeer') && source.includes('cfg.trustedProxyHeader'),
  'the panel reads the rules, their source, the socket peer and the designated header')
  // The README documents comma-OR-newline separation, so a pasted `a, b`
  // line must not arrive at the server as one invalid rule.
  assert.ok(source.includes('split(/[\\n,]/)'),
    'the rule editor splits on newlines AND commas')
  // Password-checked write: refuse a second submit while one is in flight
  // (scrypt + record write), like every other security write in this panel.
  assert.ok(source.includes('if (proxySaving || proxyPassword.length === 0) return'),
    'the container must refuse a second trusted-proxy submit while one is in flight')
  // The card stays display-only: state, requests and validation live in the
  // container (index.jsx), which is what the contract test can pin.
  const card = readFileSync(new URL('../client/src/proxy-trust-card.jsx', import.meta.url), 'utf8')
  assert.ok(!card.includes('useState'), 'the card owns no state')
  assert.ok(!card.includes('fetch('), 'the card owns no request')
  assert.ok(card.includes('disabled={saving || password.length === 0 || !dirty}'),
    'save stays disabled without a password or without an edit')
})

test('client bundle keeps react and slots as external requires (not inlined)', () => {
  for (const spec of ['react', 'react/jsx-runtime', '@deepseek-ai/dsh-client-ui-slots']) {
    assert.ok(code.includes(`require("${spec}")`), `bundle must require ${spec}`)
  }
  // The mode dropdown uses dsh's own Menu primitive instead of a native
  // <select>. It must stay an external require against the shell's frozen
  // module table — inlining host UI would fork the design and drift on
  // dsh upgrades.
  assert.ok(code.includes('require("@deepseek-ai/dsh-client-ui-primitives")'),
    'bundle must require the dsh primitives module externally')
  assert.ok(!code.includes('<select'), 'bundle must not fall back to a native select')
})

function requireStub(spec) {
  if (spec === 'react') return { useState: () => [], useEffect: () => {}, Fragment: 'fragment' }
  if (spec === 'react/jsx-runtime') return { jsx: () => ({}), jsxs: () => ({}), Fragment: 'fragment' }
  if (spec === '@deepseek-ai/dsh-client-ui-slots') return {}
  // dsh's Menu primitive: only referenced from the render tree, which the
  // contract tests never mount — a placeholder keeps the require resolvable.
  if (spec === '@deepseek-ai/dsh-client-ui-primitives') return { Menu: () => null }
  return undefined
}
