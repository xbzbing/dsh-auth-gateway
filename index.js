/**
 * dsh-auth-gateway — Cordis plugin entry.
 *
 * Provides a password login gateway in front of the dsh web server. The
 * gateway owns the external port; every HTTP request and WebSocket upgrade
 * passes its auth gate before being forwarded verbatim to the internal dsh
 * webserver (whose bundle patch moves it to a loopback-only port).
 *
 * See docs/zh/DEVELOPMENT.md for the architecture and docs/zh/SECURITY.md for
 * the security model.
 */

import { createGateway, lanAddresses } from './lib/gateway.js'
import { Config } from './lib/config.js'
import { normalizeTrustedProxies } from './lib/client-ip.js'
import { isValidCookieName } from './lib/auth.js'
import { AuditLogWriter } from './lib/audit-log.js'
import { hasPassword, setPassword, generateInitialPassword } from './lib/store.js'
import { hasOTP, getOTPStatus } from './lib/otp-store.js'
import { buildLanTrustScript } from './lib/lan-trust-script.js'
import { createCachedSecretReader } from './lib/upstream-auth.js'
import { createGatewayCredential, findAuthenticationRegistry, registerGatewayProvider } from './lib/upstream-provider.js'
import { readPackageMeta } from './lib/version.js'
import { createUpdateChecker } from './lib/update-check.js'
import { localePreference } from './lib/locale.js'

export const name = 'dsh-auth-gateway'

export { Config }

/**
 * The gateway needs the real web server running (its port is the upstream).
 * `credentials` is the official record service for the upstream
 * `client-connection/browser-session` signing secret (dsh <= 0.2.2) and the
 * panel's cookieName / cookieSecure / sessionPersistence overrides. `connection` orders the gateway after
 * Connection: on dsh >= 0.2.3 Connection exists only once its provider
 * registry (`connection:authentication`; legacy `connection.authentication`)
 * does, so the upstream-auth mode is settled when apply runs (docs/adr/0001).
 */
export const inject = ['webServer', 'credentials', 'settings', 'connection']

/** The credential record dsh persists its upstream browser-session secret in. */
const UPSTREAM_RECORD_KEY = 'client-connection/browser-session'

/** Our own credential record holding the panel's cookieSecure override. */
const COOKIE_SECURE_RECORD = 'dsh-auth-gateway/cookie-secure'

/** Our own credential record holding the panel's session-cookie name override. */
const COOKIE_NAME_RECORD = 'dsh-auth-gateway/cookie-name'

/** Our own credential record holding the panel's session-persistence decision. */
const SESSION_PERSISTENCE_RECORD = 'dsh-auth-gateway/session-persistence'

/** Our own credential record holding the panel's trusted-proxy rule override. */
const PROXY_TRUST_RECORD = 'dsh-auth-gateway/proxy-trust'

/**
 * Build the upstream browser-auth secret source (see
 * createCachedSecretReader in lib/upstream-auth.js for the caching and
 * retry semantics). `secret` is the synchronous reader handed down to the
 * forwarder; `warm` is awaited before the gateway listens so the first
 * forwarded request can never race ahead of the cache.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 */
function upstreamSecretReader(ctx) {
  return createCachedSecretReader({
    key: UPSTREAM_RECORD_KEY,
    readRecord: (key) => ctx.credentials.readRecord(key),
    onError: (err) => {
      // Transient read failure: keep the last known secret so forwarding
      // keeps working; a truly revoked secret surfaces as upstream 401s
      // (visible) rather than a silent gateway-side refusal.
      ctx.logger.warn('[dsh-auth-gateway] 读取 upstream browser-session 密钥失败: %s',
        err instanceof Error ? err.message : String(err))
    },
  })
}

/**
 * Build the credential-record persistence half of the cookieSecure override
 * (the settings panel writes it via POST /login-api/cookie-secure). The
 * record lives in our own scope (`dsh-auth-gateway/cookie-secure`, a grant
 * payload in our format — the seam treats it as opaque).
 * @param {import('@deepseek-ai/cordis').Context} ctx
 */
function cookieSecureOverrideStore(ctx) {
  return {
    read: async () => {
      try {
        const record = await ctx.credentials.readRecord(COOKIE_SECURE_RECORD)
        const mode = record?.kind === 'grant' ? record.payload?.mode : undefined
        return mode === true || mode === false || mode === 'auto' ? mode : null
      } catch (err) {
        // A broken record (or a transient service error) must not brick
        // startup: fall back to the composition value, keep the panel's
        // write path available (a failed write reports storage-failed).
        ctx.logger.warn('[dsh-auth-gateway] 读取 cookieSecure 面板覆盖失败，回退到部署配置: %s',
          err instanceof Error ? err.message : String(err))
        return null
      }
    },
    write: async (mode) => {
      await ctx.credentials.modifyRecord(COOKIE_SECURE_RECORD, async () => ({ kind: 'grant', payload: { mode } }))
    },
    clear: async () => {
      await ctx.credentials.deleteRecord(COOKIE_SECURE_RECORD)
    },
  }
}

/**
 * Build the credential-record persistence half of the session-cookie name
 * override (the settings panel writes it via POST /login-api/cookie-name).
 * The record keeps both the override (`name`, null = deployment config) and a
 * monotonic `generation` that survives resets, so an old session table can
 * never match again after a rename A → B → A. An unreadable or invalid record
 * falls back to the deployment config (never prevents startup) but yields
 * `generation: null`, which makes session restore and further name changes
 * fail closed until the record is repaired.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @returns {{read: () => Promise<import('./lib/session-store.js').CookieNameOverride|null>, write: (state: import('./lib/session-store.js').CookieNameOverride) => Promise<void>}}
 */
function cookieNameOverrideStore(ctx) {
  const invalid = () => {
    ctx.logger.warn('[dsh-auth-gateway] 会话 Cookie 名称面板记录无效，回退到部署配置并停止新的名称变更')
    return { name: null, generation: null }
  }
  return {
    read: async () => {
      try {
        const record = await ctx.credentials.readRecord(COOKIE_NAME_RECORD)
        if (record === undefined || record === null) return null
        if (record.kind !== 'grant') return invalid()
        const payload = record.payload
        if (payload === null || typeof payload !== 'object') return invalid()
        const { name, generation } = payload
        if (typeof generation !== 'number' || !Number.isSafeInteger(generation) || generation < 1) return invalid()
        if (name !== null && !isValidCookieName(name)) return invalid()
        return { name, generation }
      } catch (err) {
        ctx.logger.warn('[dsh-auth-gateway] 读取会话 Cookie 名称面板设置失败，回退到部署配置: %s',
          err instanceof Error ? err.message : String(err))
        return { name: null, generation: null }
      }
    },
    write: async ({ name, generation }) => {
      if (!Number.isSafeInteger(generation) || generation < 1
        || (name !== null && !isValidCookieName(name))) {
        throw new Error('dsh-auth-gateway: 拒绝写入无效的会话 Cookie 名称面板记录')
      }
      await ctx.credentials.modifyRecord(COOKIE_NAME_RECORD, async () => ({
        kind: 'grant', payload: { name, generation },
      }))
    },
  }
}

/**
 * Build the credential-record persistence half of the session-persistence
 * decision (the settings panel writes it via POST /login-api/session-persistence).
 * Same shape as the cookieSecure store: a grant payload in our own scope,
 * which the credentials seam treats as opaque.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 */
function sessionPersistenceStore(ctx) {
  return {
    read: async () => {
      try {
        const record = await ctx.credentials.readRecord(SESSION_PERSISTENCE_RECORD)
        const enabled = record?.kind === 'grant' ? record.payload?.enabled : undefined
        return typeof enabled === 'boolean' ? enabled : null
      } catch (err) {
        // A broken record must not brick startup: fall back to the
        // deployment config, keep the panel's write path available (a failed
        // write reports storage-failed).
        ctx.logger.warn('[dsh-auth-gateway] 读取会话持久化面板设置失败，回退到部署配置: %s',
          err instanceof Error ? err.message : String(err))
        return null
      }
    },
    write: async (enabled) => {
      await ctx.credentials.modifyRecord(SESSION_PERSISTENCE_RECORD, async () => ({ kind: 'grant', payload: { enabled } }))
    },
  }
}

/**
 * Build the credential-record persistence half of the trusted-proxy rule
 * override (the settings panel writes it via POST /login-api/trusted-proxies).
 * Same shape as the cookieSecure store: a grant payload in our own scope,
 * which the credentials seam treats as opaque. The list is re-validated on
 * read — a corrupt record degrades to the deployment config (never bricks
 * startup) — and on write, so a bad list can never reach the live matcher.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 */
function proxyTrustStore(ctx) {
  return {
    read: async () => {
      try {
        const record = await ctx.credentials.readRecord(PROXY_TRUST_RECORD)
        const proxies = record?.kind === 'grant' ? record.payload?.proxies : undefined
        // No record → null ("no override"); a record with a list → normalized
        // rules; anything else throws into the catch below.
        return Array.isArray(proxies) ? normalizeTrustedProxies(proxies) : null
      } catch (err) {
        // A broken record must not brick startup: fall back to the
        // deployment config, keep the panel's write path available (a failed
        // write reports storage-failed).
        ctx.logger.warn('[dsh-auth-gateway] 读取受信代理面板设置失败，回退到部署配置: %s',
          err instanceof Error ? err.message : String(err))
        return null
      }
    },
    write: async (rules) => {
      await ctx.credentials.modifyRecord(PROXY_TRUST_RECORD, async () => ({
        kind: 'grant', payload: { proxies: normalizeTrustedProxies(rules) },
      }))
    },
    clear: async () => {
      await ctx.credentials.deleteRecord(PROXY_TRUST_RECORD)
    },
  }
}

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {object} [config] - plugin config from the composition
 */
export async function apply(ctx, config) {
  // Upstream authentication, chosen once at startup (docs/adr/0001):
  //   dsh >= 0.2.3 — register the gateway's own provider on the official
  //     `connection:authentication` registry (legacy `connection.authentication`
  //     on older dsh); forwards carry a per-process header credential and no
  //     dsh secret is ever read;
  //   dsh <= 0.2.2 — no registry: read the browser-session secret and mint
  //     dsh's BrowserAuth cookie on the loopback hop (lib/upstream-auth.js).
  const authenticationRegistry = findAuthenticationRegistry(ctx)
  const providerMode = authenticationRegistry !== undefined
  const upstreamCredential = providerMode ? createGatewayCredential() : undefined
  const upstream = providerMode ? undefined : upstreamSecretReader(ctx)
  // The panel override of the cookie Secure policy, persisted through the
  // credential record; read BEFORE the gateway listens so the first login
  // already applies it (empty record → the composition value rules).
  const cookieSecureOverrideStoreInstance = cookieSecureOverrideStore(ctx)
  const cookieSecureOverride = await cookieSecureOverrideStoreInstance.read()
  // Read the session-cookie name override before the gateway is constructed:
  // it is part of the gateway identity and every route/cookie helper uses it.
  const cookieNameOverrideStoreInstance = cookieNameOverrideStore(ctx)
  const cookieNameOverride = await cookieNameOverrideStoreInstance.read()
  // Same for the session-persistence decision, read BEFORE the gateway listens
  // so the very first request already sees the effective value (and, when it
  // is on, the persisted session table is restored before anything is served).
  const sessionPersistenceStoreInstance = sessionPersistenceStore(ctx)
  const sessionPersistenceOverride = await sessionPersistenceStoreInstance.read()
  // Same for the trusted-proxy rules, read BEFORE the gateway listens so the
  // very first request already resolves source addresses with the effective
  // list (empty record → the deployment `trustedProxies` rules).
  const proxyTrustStoreInstance = proxyTrustStore(ctx)
  const proxyTrustOverride = await proxyTrustStoreInstance.read()
  // Running version + repository, read from the package.json shipped beside
  // this module: the settings panel displays them and the update check
  // compares against them. Read once per apply — a deploy replaces both the
  // code and its metadata together.
  const packageMeta = readPackageMeta()
  // Settle upstream authentication BEFORE the gateway listens: the first
  // forwarded request must never race ahead of it (that would cost one
  // visible upstream 401). Provider mode waits for the registration and
  // FAILS LOUD on timeout — starting anyway would serve a login page whose
  // every forward is 401'd upstream ("started fine, completely broken" is
  // the hardest state to diagnose). Cookie mode populates the secret cache;
  // a failed or absent read still resolves, and the upstream answers 401
  // until the record appears.
  if (upstreamCredential !== undefined && authenticationRegistry !== undefined) {
    const registered = await registerGatewayProvider(ctx, upstreamCredential, { registryKey: authenticationRegistry.key })
    if (!registered) {
      throw new Error(
        `dsh-auth-gateway: ${authenticationRegistry.key} provider registration timed out (10s) — on dsh >= 0.2.3 `
        + 'every forwarded request would be rejected 401 by the upstream, so the gateway refuses to start in '
        + 'that state. Check that Connection is loaded and healthy, then restart.',
      )
    }
    ctx.logger.info('[dsh-auth-gateway] 上游认证：官方认证提供者（%s）', authenticationRegistry.key)
  } else {
    await upstream?.warm()
    ctx.logger.info('[dsh-auth-gateway] 上游认证：签发 BrowserAuth cookie（dsh <= 0.2.2 回退路径）')
  }
  // `onError` is assigned just below; LoginGateway only ever reads it through
  // an optional call, so an unwired sink is a no-op.
  const gateway = createGateway(config, {
    upstreamSecretReader: upstream?.secret,
    upstreamCredential,
    localePreference: () => localePreference(ctx.settings),
    versionInfo: packageMeta,
    cookieSecureOverride,
    cookieSecureOverrideStore: cookieSecureOverrideStoreInstance,
    cookieNameOverride,
    cookieNameOverrideStore: cookieNameOverrideStoreInstance,
    sessionPersistenceOverride,
    sessionPersistenceStore: sessionPersistenceStoreInstance,
    trustedProxiesOverride: proxyTrustOverride,
    trustedProxiesOverrideStore: proxyTrustStoreInstance,
    // Automatic checks are opt-IN (default off), so a fresh install makes no
    // outbound request. The panel's "check for updates" button drives an
    // explicit on-demand check whatever this is set to.
    updateCheckAuto: config?.updateCheck ?? false,
    updateChecker: createUpdateChecker({
      current: packageMeta.version,
      // Surface a found release in the console once per successful check:
      // a headless deployment has no panel open to notice it otherwise.
      onResult: (snapshot) => {
        if (snapshot.updateAvailable === true) {
          ctx.logger.info('[dsh-auth-gateway] 发现新版本 %s（当前 %s），详见 %s',
            snapshot.latest, packageMeta.version, packageMeta.repository + '/releases')
        }
      },
    }),
  })

  // Browser-side compatibility for authenticated pages. The randomUUID
  // polyfill can run at the start of <head>; it also publishes the gateway's
  // basePath ('' for root) as a global so the client settings panel builds
  // API paths and redirects that survive sub-path (reverse-proxy) deployments.
  // LAN trust has TWO layers: (1) the loader proxy injected below — the
  // sanctioned minimal intervention that flips connection.isLoopback true at
  // REGISTRATION time, before any consumer snapshots it (see
  // lib/lan-trust-script.js for the mechanism and its boundaries); (2) a
  // getter in the client plugin (client/src/index.jsx installLanTrust) that
  // covers boots where the loader bootstrap did not run. Both restore the
  // authenticated-LAN settings persistence that the gateway's own
  // authentication makes safe; neither touches ctx.provide.
  const randomUUIDScript = '<script>'
    + 'window.__dshAuthGatewayBasePath__=' + JSON.stringify(gateway.basePath) + ';'
    + 'if (typeof crypto !== "undefined" && typeof crypto.randomUUID !== "function") {'
    + 'crypto.randomUUID = function () {'
    + 'var b = crypto.getRandomValues(new Uint8Array(16));'
    + 'b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;'
    + 'var h = "";'
    + 'for (var i = 0; i < 16; i++) h += (i === 4 || i === 6 || i === 8 || i === 10 ? "-" : "") + b[i].toString(16).padStart(2, "0");'
    + 'return h;'
    + '};'
    + '}'
    + '</script>'

  ctx.effect(() => ctx.webServer.tapIndex((html) => {
    const withPolyfill = html.replace('<head>', `<head>${randomUUIDScript}`)
    // The LAN trust script must run AFTER the loader bootstrap has defined
    // `window.__ModuleLoader__` (queue mode) but before any bundle registers.
    // dsh's index defines it inline (window.__ModuleLoader__={...}); insert
    // right after that script tag, falling back to the end of <head>.
    const marker = 'window.__ModuleLoader__='
    const loaderStart = withPolyfill.indexOf(marker)
    const loaderEnd = loaderStart === -1 ? -1 : withPolyfill.indexOf('</script>', loaderStart)
    if (loaderStart === -1 || loaderEnd === -1) {
      // No recognizable loader bootstrap — still inject at <head> end so the
      // polyfill works; the LAN trust guard degrades silently.
      return withPolyfill.replace('</head>', `${buildLanTrustScript()}</head>`)
    }
    const insertAt = loaderEnd + '</script>'.length
    return withPolyfill.slice(0, insertAt) + buildLanTrustScript() + withPolyfill.slice(insertAt)
  }), 'dsh-auth-gateway: randomUUID + basePath global + LAN trust bootstrap')

  // Safety net: the whole design assumes the internal webserver is loopback-only.
  // The bundle patch enforces it, but a manual composition may forget.
  if (ctx.webServer.host !== '127.0.0.1') {
    ctx.logger.warn(
      '[dsh-auth-gateway] webServer is listening on %s; the internal port stays reachable '
      + 'outside this machine. The bundle patch sets host 127.0.0.1 — verify your composition.',
      ctx.webServer.host,
    )
  }

  gateway.onError = (err) => {
    ctx.logger.warn('[dsh-auth-gateway] %s', err instanceof Error ? err.message : String(err))
  }

  // Deployment-configuration warnings (e.g. forced cookieSecure over a
  // plain-HTTP link) go to the CONSOLE as well as the logger: ctx.logger is
  // buffer-only in the current dsh runtime (the built-in exporter keeps the
  // last 1000 records in memory), and a headless LAN box has no panel open
  // to explain why logins "succeed" but hold no session.
  gateway.onConfigWarning = (err) => {
    const message = err instanceof Error ? err.message : String(err)
    console.warn(message)
    ctx.logger.warn('[dsh-auth-gateway] %s', message)
  }

  // Durable audit trail. ctx.logger is buffer-only in the current dsh runtime
  // (its built-in exporter keeps the last 1000 records in memory), so auth
  // events and brute-force alerts are additionally appended as JSONL to
  // $DSH_HOME/auth-gateway/log/audit.log — the persistent, greppable record.
  // Daily rotation, 90-day retention; write failures degrade to a warn line
  // and never touch the auth flow (see lib/audit-log.js).
  const auditLog = new AuditLogWriter({
    onError: (err) => {
      const suppressed = err.suppressed > 0 ? `（已抑制 ${err.suppressed} 条重复告警）` : ''
      ctx.logger.warn('[dsh-auth-gateway] 审计日志写入失败%s: %s', suppressed, err.message)
    },
    onRecover: () => {
      ctx.logger.info('[dsh-auth-gateway] 审计日志写入已恢复')
    },
    onMigrate: (line) => {
      // Pre-0.5.1 audit files found at the credential-dir root were folded
      // into log/ so the trail stays continuous across upgrades.
      ctx.logger.info('[dsh-auth-gateway] 审计日志迁移: %s', line)
    },
  })
  auditLog.open()

  // Brute-force alerts, through dsh's official channels only: a Host log
  // line plus a Cordis event (`dsh-auth-gateway/brute-force`) any plugin
  // can listen to. No DOM/UI poking — surfacing this in the GUI would be a
  // client-plugin slot registration (out of scope for the host-only plugin).
  gateway.onSecurityEvent = (payload) => {
    ctx.logger.warn('[dsh-auth-gateway] 疑似暴力破解: %s', JSON.stringify(payload))
    ctx.emit('dsh-auth-gateway/brute-force', payload)
    // Same alert lands in the file trail. sourceAddress is absent for the
    // process-wide `global-rate-limit` event; the writer omits undefined
    // fields, so the line carries only what the payload had.
    auditLog.append({
      kind: payload.kind,
      ip: payload.sourceAddress,
      limit: payload.limit,
      windowSeconds: payload.windowSeconds,
      maxFailures: payload.maxFailures,
      lockedUntil: payload.lockedUntil,
    })
  }

  // Auth audit: login success/failure, logout and password change go to the
  // host log at info level and to the audit.log file sink. Payloads carry
  // only {kind, ip, reason?} — never credentials, OTP codes or session tokens.
  gateway.onAuthEvent = (payload) => {
    const { kind, ip, reason } = payload
    const detail = reason === undefined ? '' : ` reason=${reason}`
    const label = {
      'login-success': '登录成功',
      'login-failed': '登录失败',
      'logout': '登出',
      'password-change': '修改密码成功',
      'password-change-failed': '修改密码失败',
      'otp-enabled': '启用 OTP 成功',
      'otp-enable-failed': '启用 OTP 失败',
      'otp-disabled': '禁用 OTP 成功',
      'otp-disable-failed': '禁用 OTP 失败',
      'session-persistence-change': '会话持久化设置已变更',
      'session-persistence-change-failed': '会话持久化设置变更失败',
      'cookie-name-change': '会话 Cookie 名称已变更',
      'cookie-name-change-failed': '会话 Cookie 名称变更失败',
      'trusted-proxies-change': '受信代理规则已变更',
      'trusted-proxies-change-failed': '受信代理规则变更失败',
      'session-persist-failed': '会话落盘失败',
      'session-persistence-restore': '会话持久化启动恢复',
      'session-carry-restore': '会话随进程内重新加载移交',
    }[kind] ?? kind
    ctx.logger.info('[dsh-auth-gateway] %s ip=%s%s', label, ip, detail)
    auditLog.append(payload)
  }

  // Fail loud on a taken port (misconfiguration), like the webserver does.
  // Restore the persisted session table BEFORE the listener starts — and
  // after both sinks above are wired, so a discarded or unreadable table is
  // warned about and audited instead of vanishing silently.
  gateway.restorePersistedSessions()
  await gateway.start()

  // First run: mint an auto-generated initial password BEFORE the gateway
  // serves anything. The plaintext is printed once to the console (this
  // machine — the local trust model); the stored record is scrypt-hashed
  // with an `initial` marker, and any session logged in with it is forced
  // through /onboarding until the user sets a personal password.
  if (!hasPassword()) {
    const initial = generateInitialPassword()
    await setPassword(initial, { initial: true })
    // Bilingual notice: the full Chinese block first, then the full English
    // block, split by a dashed line — the same credential either way (a
    // single `initial` value). The host console cannot know the browser's
    // language reliably, so both are shown.
    console.log('')
    console.log('============================================================')
    console.log('  dsh-auth-gateway: 首次部署初始密码')
    console.log(`  初始密码: ${initial}`)
    console.log('  请使用该密码登录；登录后将引导你设置新的访问密码。')
    console.log('  （初始密码为一次性凭据，设置新密码后自动失效）')
    console.log('  初次登录可在引导页绑定 OTP，或稍后在「认证设置」面板中绑定。')
    console.log('------------------------------------------------------------')
    console.log('  dsh-auth-gateway: first-run initial password')
    console.log(`  Initial password: ${initial}`)
    console.log('  Log in with it; you will be guided to set your own access password.')
    console.log('  (One-time credential — invalidated once you set a new password)')
    console.log('  You can bind OTP on the onboarding page, or later from the Auth Settings panel.')
    console.log('============================================================')
    console.log('')
  }

  ctx.effect(() => async () => {
    await gateway.close()
    // Graceful shutdown drains in-flight audit writes; a hard crash can
    // still lose the single line that was being written.
    await auditLog.flush()
  }, 'dsh-auth-gateway: gateway listen')

  // The real URL line. dsh's own line prints the INTERNAL webserver address
  // (loopback-only by design), which would mislead; this one names the
  // gateway — the address everyone should open. An operator-declared
  // `--public-url` wins: it is the canonical external root, and it is also
  // what dsh feeds into its runtime context and DSH_WEB_URL, so the console
  // must not disagree with them. LAN hints only when the gateway actually
  // listens on all interfaces.
  const declaredUrl = ctx.get('webStartup')?.publicUrl
  const localUrl = `http://127.0.0.1:${gateway.listenPort}`
  const lan = lanAddresses()
  const lanHint = gateway.listenHost === '0.0.0.0' && lan.length > 0
    ? ` (LAN: http://${lan[0]}:${gateway.listenPort})`
    : ''
  console.log(`dsh web: ${declaredUrl ?? localUrl}${lanHint}`)
  ctx.logger.info('[dsh-auth-gateway] gateway listening on http://%s:%s -> http://%s:%s',
    gateway.listenHost, gateway.listenPort, gateway.upstreamHost, gateway.upstreamPort)

  // Log the actual OTP state once the gateway is serving.
  try {
    if (hasOTP() && getOTPStatus().enabled) {
      ctx.logger.info('[dsh-auth-gateway] OTP 已激活，登录需密码 + 验证码')
    }
  } catch (err) {
    // A corrupt OTP record fails loud at request time (mapped to a JSON
    // error); it must not take the whole plugin down over a log line.
    ctx.logger.warn('[dsh-auth-gateway] 读取 OTP 状态失败: %s',
      err instanceof Error ? err.message : String(err))
  }
}

export default { name, inject, apply, Config }
