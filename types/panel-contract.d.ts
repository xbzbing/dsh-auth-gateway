/**
 * Wire contract for the settings panel's `/login-api/*` responses.
 *
 * Both halves of this contract live in this repo — lib/gateway-panel-api.js
 * produces these bodies, and client/src/index.jsx consumes them — and the field
 * names are what actually cross the wire. They are defined once here so the
 * producer is checked against them: renaming a field on the host side without
 * updating this type is a `npm run typecheck` failure instead of a panel that
 * silently shows a default.
 *
 * The client half is guarded separately by tests/client-contract.test.mjs,
 * which pins the exact key strings on the panel source (the panel is not part
 * of the typecheck config — checking JSX would require React's types plus the
 * dsh client UI packages as devDependencies).
 *
 * Note the two deliberate shape choices, both load-bearing:
 *   - `requestSecure` is TOP-level, not inside the plugin config block: it is
 *     the gateway's own view of this request's transport, not a plugin setting
 *     (reading it from the config block would always be undefined).
 *   - the plugin config block spreads the resolved OTP config
 *     (`...gateway.otp`, lib/config.js), which is where `otpDigits` comes from.
 */

/** Effective Cookie-Secure policy: 'auto' follows the connection, true/false pin it. */
export type CookieSecureMode = 'auto' | true | false

/** Whether the effective policy comes from the deployment config or a panel override. */
export type CookieSecureSource = 'deployment' | 'panel'

/** Where the effective session-persistence decision comes from. */
export type SessionPersistenceSource = 'deployment' | 'panel'

/** Where the effective session-cookie name comes from. */
export type CookieNameSource = 'deployment' | 'panel'

/** Where the effective trusted-proxy rule list comes from. */
export type ProxyTrustSource = 'deployment' | 'panel'

/**
 * The plugin's own block inside `config`. Index-signature'd because the body
 * spreads the whole resolved OTP config (issuer, period, window, …); the
 * members below are the ones the panel actually reads.
 */
export interface PanelPluginConfig {
  [key: string]: unknown
  /** Whether OTP is active for this gateway (lib/gateway-otp.js). */
  otpEnabled?: boolean
  /** Digits the panel must expect in the OTP input (config `otpDigits`). */
  otpDigits?: number
  /** Raw OTP status snapshot. */
  otpStatus?: unknown
  /** Resolved policy, already normalised by the gateway. */
  cookieSecure?: CookieSecureMode
  /** Where {@link cookieSecure} comes from. */
  cookieSecureSource?: CookieSecureSource
  /** Effective session-cookie name (panel override beats the config). */
  cookieName?: string
  /** Where {@link cookieName} comes from. */
  cookieNameSource?: CookieNameSource
  /** The deployment-config value, used when restoring that value. */
  cookieNameDeployment?: string
  /** Effective session-persistence decision (panel override beats the config). */
  sessionPersistence?: boolean
  /** Where {@link sessionPersistence} comes from. */
  sessionPersistenceSource?: SessionPersistenceSource
  /** Effective trusted-proxy rules — addresses, CIDR ranges or `loopback` (panel override beats the config). */
  trustedProxies?: string[]
  /** Where {@link trustedProxies} comes from. */
  trustedProxiesSource?: ProxyTrustSource
  /** Canonical socket peer of THIS settings request: the address an admin behind a proxy must add to the list. */
  trustedProxiesPeer?: string | null
  /** The ONE forwarding header this deployment believes (`x-forwarded-for` or `x-real-ip`). */
  trustedProxyHeader?: string
}

/** Body of `GET /login-api/settings`. */
export interface PanelSettingsBody {
  ok: boolean
  /**
   * Whether THIS request reached the gateway over a secure transport (TLS
   * socket or `X-Forwarded-Proto: https`). Absent on older gateways, in which
   * case the panel falls back to the browser's own protocol.
   */
  requestSecure?: boolean
  config: {
    'dsh-auth-gateway': PanelPluginConfig
  }
}

/** Body of `GET /login-api/version` (also served for `?refresh=1`). */
export interface PanelVersionBody {
  ok: boolean
  version?: string
  repository?: string
  update?: {
    latest?: string | null
    updateAvailable?: boolean | null
    checkedAt?: string | null
    /** Failure reason when the check could not complete; null when it did. */
    error?: string | null
  }
}

/**
 * Body of `POST /login-api/session-persistence`.
 *
 * `durable` reports whether the on-disk state now matches the decision
 * (table written / file deleted). A false is a DEGRADED success, not a
 * failure: the sessions stay valid in memory, so a disk problem can never
 * lock the operator out — the panel just says the file is not in sync.
 */
export interface PanelSessionPersistenceBody {
  ok: boolean
  sessionPersistence?: boolean
  sessionPersistenceSource?: SessionPersistenceSource
  durable?: boolean
  /** Machine code on failure (`bad-payload`, `invalid-password`, `rate-limited`,
   *  `too-many-attempts`, `storage-unavailable`, `storage-failed`). */
  error?: string
  retryAfterSeconds?: number
}

/** Body of `POST /login-api/cookie-name`. */
export interface PanelCookieNameBody {
  ok: boolean
  cookieName?: string
  cookieNameSource?: CookieNameSource
  cookieNameDeployment?: string
  /** True only when the effective name changed and every session was revoked. */
  changed?: boolean
  /** Machine code on failure (`invalid-cookie-name`, `change-in-progress`,
   *  `rate-limited`, `storage-unavailable`, `storage-failed`, `epoch-unavailable`, `session-revoke-failed`). */
  error?: string
}

/**
 * Body of `POST /login-api/trusted-proxies` (save or `{reset: true}`), the
 * panel editor for the rules that decide whether a forwarding header may be
 * believed (lib/client-ip.js).
 */
export interface PanelTrustedProxiesBody {
  ok: boolean
  /** The effective rules after the write (or the unchanged effective list). */
  trustedProxies?: string[]
  /** Where {@link trustedProxies} comes from after the write. */
  trustedProxiesSource?: ProxyTrustSource
  /** Machine code on failure (`bad-payload`, `invalid-rule`, `invalid-password`,
   *  `rate-limited`, `too-many-attempts`, `storage-unavailable`, `storage-failed`,
   *  `onboarding-required`). */
  error?: string
  retryAfterSeconds?: number
}
