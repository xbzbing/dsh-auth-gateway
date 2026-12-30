/**
 * Upstream authentication through dsh's official provider registry
 * (dsh >= 0.2.3-alpha.1, see docs/adr/0001-official-authentication-provider.md).
 *
 * Connection exposes the provider registry as `connection:authentication`
 * (dsh >= 0.4.0; older dsh spells it `connection.authentication`):
 * webserver admission asks every registered provider in order and admits
 * the first Peer returned. The gateway registers one provider that
 * recognizes a per-process random credential carried in a request header.
 * The forwarder attaches that header only to requests that already passed
 * the password/OTP gate, so dsh admits them as the gateway's own owner
 * Peer — no dsh secret is read and no dsh-format cookie is minted.
 *
 * On dsh <= 0.2.2 the registry does not exist; index.js then keeps the
 * cookie-minting path in lib/upstream-auth.js. One path is chosen at startup.
 *
 * Pure node:crypto, zero dependencies. Never logs the credential.
 */

import { randomBytes, timingSafeEqual } from 'node:crypto'

/** Request header carrying the gateway credential on the loopback hop (lowercase: node:http header keys). */
export const GATEWAY_CREDENTIAL_HEADER = 'x-dsh-auth-gateway-credential'

/** Name of the child plugin owning the provider registration and the Peer. */
export const PROVIDER_PLUGIN_NAME = 'dsh-auth-gateway/authentication'

/** Associated-service key in dsh >= 0.4.0 (Cordis 4.2+). */
export const AUTHENTICATION_REGISTRY_KEY = 'connection:authentication'

/** Pre-0.4 spelling; dsh 0.4.x still normalizes it, older dsh only knows it. */
export const LEGACY_AUTHENTICATION_REGISTRY_KEY = 'connection.authentication'

/**
 * Delete any browser-supplied gateway credential header. Every forward calls
 * this before (optionally) attaching the real one, so a client can never
 * smuggle a value of its own to the upstream.
 * @param {Record<string, unknown>} headers - mutable outgoing header object.
 */
export function stripGatewayCredential(headers) {
  delete headers[GATEWAY_CREDENTIAL_HEADER]
}

/**
 * Create the per-process credential.
 * @returns {{ attach: (headers: Record<string, unknown>) => void, matches: (headers: unknown) => boolean }}
 *   `attach` sets the header on an outgoing forward; `matches` is the
 *   provider's constant-time check over node:http or Fetch headers.
 */
export function createGatewayCredential() {
  const value = randomBytes(32).toString('base64url')
  const expected = Buffer.from(value, 'utf8')
  return {
    attach(headers) {
      headers[GATEWAY_CREDENTIAL_HEADER] = value
    },
    matches(headers) {
      if (typeof headers !== 'object' || headers === null) return false
      const raw = typeof (/** @type {any} */ (headers)).get === 'function'
        ? /** @type {any} */ (headers).get(GATEWAY_CREDENTIAL_HEADER)
        : /** @type {Record<string, unknown>} */ (headers)[GATEWAY_CREDENTIAL_HEADER]
      if (typeof raw !== 'string') return false
      const actual = Buffer.from(raw, 'utf8')
      return actual.length === expected.length && timingSafeEqual(actual, expected)
    },
  }
}

/**
 * Find the provider registry and the Cordis service key that reaches it.
 * The colon key is tried first; dsh 0.2.3–0.3.x only has the legacy dot key,
 * while dsh 0.4.x accepts both (the dot key is a deprecated alias). Uses
 * `ctx.get`, which reads a service without an inject requirement; the plugin
 * injects `connection`, and on dsh >= 0.2.3 Connection only exists once its
 * registry does, so the answer is settled by the time `apply` runs.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @returns {{ key: string, registry: { register: (provider: object) => unknown } } | undefined}
 */
export function findAuthenticationRegistry(ctx) {
  for (const key of [AUTHENTICATION_REGISTRY_KEY, LEGACY_AUTHENTICATION_REGISTRY_KEY]) {
    try {
      const registry = /** @type {{ register?: unknown } | undefined} */ (ctx.get(key))
      if (typeof registry?.register === 'function') {
        return { key, registry: /** @type {{ register: (provider: object) => unknown }} */ (registry) }
      }
    } catch {
      // A missing or inactive service must not prevent trying the other key.
    }
  }
  return undefined
}

/**
 * Whether the running dsh offers the provider registry (either service key).
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @returns {boolean}
 */
export function hasAuthenticationRegistry(ctx) {
  return findAuthenticationRegistry(ctx) !== undefined
}

/**
 * Register the gateway provider from a child plugin that injects both
 * services, so the registration and the Peer belong to that child scope and
 * are withdrawn when the gateway unloads (register() ties the registration
 * to the calling scope through Cordis's service tracker — see
 * ConnectionAuthentication.register in dsh-client-connection).
 * @param {import('@deepseek-ai/cordis').Context} ctx - the gateway plugin context.
 * @param {{ matches: (headers: unknown) => boolean }} credential
 * @param {object} [options]
 * @param {number} [options.timeoutMs] - give up waiting after this long.
 * @param {string} [options.registryKey] - the associated-service key chosen
 *   by findAuthenticationRegistry (defaults to the dsh >= 0.4 colon key).
 * @returns {Promise<boolean>} true once registered; false on timeout —
 *   index.js then FAILS STARTUP rather than running a gateway whose every
 *   forward is 401'd upstream (a late registration can no longer help,
 *   because the child scope is torn down with the failed apply).
 */
export function registerGatewayProvider(ctx, credential, {
  timeoutMs = 10_000,
  registryKey = AUTHENTICATION_REGISTRY_KEY,
} = {}) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { resolve(false) }, timeoutMs)
    timer.unref?.()
    const providerPlugin = {
      name: PROVIDER_PLUGIN_NAME,
      inject: ['connection', registryKey],
      /** @param {import('@deepseek-ai/cordis').Context} scope */
      apply(scope) {
        try {
          const peer = scope.connection.createPeer({ principal: { kind: 'owner' } })
          const registry = /** @type {{ register: (provider: object) => unknown }} */ (scope[registryKey])
          registry.register({
            authenticate: (request) => (credential.matches(request?.headers) ? peer : undefined),
          })
        } catch (error) {
          clearTimeout(timer)
          // The promise already carries the failure; rethrowing would make
          // Cordis log the same error a second time (child-fiber error plus
          // the rejected registration).
          reject(error)
          return
        }
        clearTimeout(timer)
        resolve(true)
      },
    }
    // dsh 0.4.1-alpha.1 (Cordis 4.3) adds ctx.use and deprecates ctx.plugin;
    // earlier dsh only exposes ctx.plugin. Probe structurally so this module
    // still type-checks against the pinned Cordis 4.0 dev dependency. Older
    // Cordis throws when an undeclared context property is read, so the probe
    // itself must catch that miss rather than use `typeof ctx.use`.
    let use
    try {
      use = /** @type {{ use?: (plugin: object) => unknown }} */ (ctx).use
    } catch {
      // Missing property on an older Cordis context: fall back to ctx.plugin.
    }
    if (typeof use === 'function') use.call(ctx, providerPlugin)
    else ctx.plugin(providerPlugin)
  })
}
