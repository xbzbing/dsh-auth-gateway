# dsh-auth-gateway

<p align="center">
  <img src="docs/assets/banner-en.png" alt="dsh-auth-gateway banner" width="880">
</p>

<p align="center">
<a href="https://www.npmjs.com/package/dsh-auth-gateway"><img src="https://img.shields.io/npm/v/dsh-auth-gateway.svg" alt="npm version"></a>
<a href="https://www.npmjs.com/package/dsh-auth-gateway"><img src="https://img.shields.io/npm/dt/dsh-auth-gateway.svg" alt="npm total downloads"></a>
<a href="LICENSE"><img src="https://img.shields.io/npm/l/dsh-auth-gateway.svg" alt="npm license"></a>
</p>

<p align="center"><b>Language: <a href="README.md">简体中文</a> | English</b></p>

A Cordis plugin that puts an authentication gate in front of the [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) Web UI: **password auth + TOTP two-factor authentication + layered brute-force protection + session management + login audit**, with **real interception of every request** (HTTP and WebSocket) at the gateway layer — unauthenticated traffic never reaches the backend.

`dsh web`'s official authentication targets the local loopback only: since dsh 0.1.2 the internal webserver enforces built-in browser authentication (BrowserAuth), but it is just a single authority-bound bearer cookie — the design note states plainly *"There is no logout operation"* and that *"Authentication does not configure TLS, forwarding-header interpretation, or proxies"*. dsh 0.2.1 did add a native HTTPS listener (`--tls-cert` / `--tls-key`) and concrete-IP binding for direct deployments (the CLI only rejects wildcard addresses such as `0.0.0.0` and accepts concrete address literals), yet the authentication layer itself still has **no logout, no password or multi-factor auth, no brute-force protection, and no login audit**. This plugin fills that missing remote-access authentication itself, as an in-process gateway: the gateway exclusively owns the external port, the bundle patch binds the internal webserver to the loopback address, and the gateway is the only way in.

**Official authentication-provider integration (from dsh 0.2.3)**: through 0.2.2, dsh reserved no integration channel for putting another authentication gateway in front of it; dsh 0.2.3 added an authentication provider registry to Connection and the channel opened — the webserver asks each registered provider at admission, the first one to recognize the credential wins (401 otherwise), and both the official Token and remote-connection join through it. The gateway runs in the same process as dsh and registers its own provider directly: the loopback hop carries an in-process random credential that the provider recognizes before letting the request through, so there is no need to read key records or reproduce BrowserAuth's private cookie format (motivation and trade-offs in [ADR-0001](docs/adr/0001-official-authentication-provider.md)). dsh 0.2.2 and below keep cookie minting, chosen automatically at startup. From dsh 0.4.0-alpha.1 the associated-service key is `connection:authentication`; the legacy `connection.authentication` is still detected as a fallback. The registry only verifies credentials at admission — logout, password or multi-factor auth, brute-force protection, and login audit are still absent entirely and are supplied by the gateway.

This project supports `dsh >= 0.1.5-rc.2` (declared through `engines.dsh` in `package.json`, with no upper bound); `0.2.2-rc.2`, `0.3.0-rc.1`, and `0.4.1-alpha.1` have passed isolated-profile end-to-end verification.

> **Known limitation**: **signing in to a DeepSeek account does not work over remote access** (domain, reverse proxy, LAN IP — any non-loopback http entry): clicking "sign in with a DeepSeek account" in the bottom-left fails immediately with "Could not sign in". **Everything else works normally** (sessions, models, tools, settings). The root cause is upstream: dsh requires the **browser origin** to be a loopback http origin with an explicit non-zero port, and a loopback address resolves on the machine running the **browser** — so **this plugin cannot work around it server-side** (remote access is exactly what this plugin provides, which makes the limitation unavoidable in that setup). Triage and evidence in [docs/en/TROUBLESHOOTING.md](docs/en/TROUBLESHOOTING.md) §10.
>
> **Manual workarounds** (step-by-step in [docs/en/DEPLOYMENT.md](docs/en/DEPLOYMENT.md), section "Signing in to a DeepSeek account over remote access"):
>
> 1. **Loopback access on the same machine**: when the browser runs next to dsh, open `http://127.0.0.1:<gateway port>`;
> 2. **SSH local port forward**: when the browser is elsewhere, run `ssh -L 8080:127.0.0.1:<gateway listenPort> <host>` (the first port is local and can be any free port) and browse `http://127.0.0.1:8080`;
> 3. **Any other loopback forward**: any tunnel / port-forward tool that maps `http://127.0.0.1:<explicit port>` to the remote gateway (VS Code, `kubectl port-forward`, `gost`, …);
> 4. **Switch to the API Key route**: click "Add API Key" in the sign-in dialog — the established substitute on domain-only / reverse-proxy deployments.

**Companion desktop app**: to manage remote dsh instances from the desktop, use [dsh-hub-desktop](https://github.com/xbzbing/dsh-hub-desktop) — an Electron desktop client that manages **local processes, SSH tunnels, and remote HTTP connections** in one place. It authenticates against this plugin's gateway protocol (**password + TOTP + HttpOnly cookie injection**, with five-state gateway detection), with a credential vault for silent sign-in and in-instance plugin management (install / check for updates / uninstall).

## Installation and Uninstallation

```bash
# Install (from npm registry)
dsh plugin --profile web add dsh-auth-gateway@latest

# Start (external port 8080, internal webserver auto-moves to 8081; --no-open stops dsh opening a browser)
dsh web --port 8080 --no-open

# Uninstall (clean credentials first, then remove)
~/.dsh/profiles/web/node_modules/.bin/dsh-auth-gateway-uninstall
dsh plugin --profile web remove dsh-auth-gateway
```

- Supports installation from a GitHub Release asset (tgz — paste the download URL straight into dsh), the GitHub repository, or a local directory — see [docs/en/INSTALL.md](docs/en/INSTALL.md);
- Forgot your password? Use `dsh-auth-gateway-reset` to reset (restart prints a new initial password to the console);
- Deployment guide: [docs/en/DEPLOYMENT.md](docs/en/DEPLOYMENT.md)

## Features

- **Password auth**: on first deployment an initial password is auto-generated and printed to the console (one-time credential); after login you are guided to set a personal password (scrypt-hashed), and every subsequent visit requires login;
- **Two-factor authentication (TOTP)**: optional; works with Google Authenticator, Authy, 1Password and other mainstream authenticators; ships with one-time backup codes (scrypt-hashed, single-use) for recovery when a device is lost; **the OTP secret is stored encrypted at rest with AES-256-GCM** (master key from the `DSH_AUTH_GATEWAY_MASTER_KEY` env var or an auto-generated `auth-gateway/otp-master.key`), so a disk disclosure no longer exposes the second-factor root key;
- **Real request interception**: unauthenticated API/XHR requests (including plugin fetch requests with `Accept: */*`) return 401 JSON, browser page navigations get 302 to the login page, and WebSocket upgrades are rejected outright; the **upstream-owned one-shot handshake path** (`publicPaths`, default `/oauth/callback`) is the only **anonymous upstream-handshake** exception (public static assets are already exempt) — the dsh account-login callback is a **cross-site top-level navigation** back from the platform, so the browser cannot present a session cookie; see [SECURITY.md](docs/en/SECURITY.md#anonymous-upstream-handshake-paths). Authenticated traffic is forwarded transparently (Host/Origin normalization, compatible with the internal trust fence);
- **Login audit**: login success / failure / logout / password change and brute-force alerts (lockouts / rate limits) are logged via `ctx.logger.info`/`warn` (with source IP and failure reason — never any credentials) and **persisted** to `$DSH_HOME/auth-gateway/log/audit.log` (JSONL, rotated daily, 90-day retention), forming a complete audit trail;
- **Layered brute-force protection**: per-source lockout on password failures (default 5 failures / 5 min) + global rate limit (default 60 attempts/min) + per-source OTP/backup-code limit (default 10/min); scrypt runs asynchronously on the libuv thread pool, so login floods never block the event loop;
- **Session management**: 256-bit tokens (30 days), HttpOnly + SameSite=Strict cookies; changing the password or disabling OTP revokes all sessions. Sessions are in-memory by default (a dsh restart signs everyone out); persistence is optional (`sessionPersistence` / the panel switch, current password required) and stores the table AES-256-GCM sealed, bound to the password and OTP fingerprints — any credential change invalidates the whole table, so a revocation whose write failed can never resurrect old tickets, and a single sign-out whose write fails is reported as 500 instead of a clean sign-out;
- **Compliant shape**: a host-only plugin (zero build, zero runtime dependencies) plus an optional client half (settings panel, source-built); the bulk goes through official dsh extension points (`ctx.effect`, `webServer.tapIndex`, `ctx.slots`) — with one recorded security exception: LAN trust (minimal interception of the connection registration so the Models settings page works on domain/reverse-proxy access; see [TROUBLESHOOTING §1](docs/en/TROUBLESHOOTING.md)).

## What this plugin does not do

The following requirements **cannot truly be delivered on a single instance** — they presuppose process/OS-enforced execution and storage isolation (separate OS accounts, containers, or a sandbox), and this plugin, an authentication gateway running inside the dsh process, cannot provide that layer. They are listed here so expectations stay honest:

- **Multi-account login / multi-tenancy**: dsh is a single-user tool — one Home, one set of model credentials, and every session and data file (`sessions/`, `workspace/`, `.credentials.yaml`) lives on local disk under the authority of the OS account running dsh. An account layer on top of the gateway can only distinguish *who is logging in* (access control + audit); it cannot isolate *who can see what*: any authenticated user can read every session and credential of the same Home through dsh's tool execution. **Without OS/container/sandbox isolation there is no real multi-tenancy** — this plugin does not and cannot do it.
- **Role-based permission limits (user/admin)**: likewise, roles can only take effect at the gateway's own HTTP routing layer (e.g. restricting gateway-admin features); they cannot constrain dsh's internal capability surface — once a normal user passes the authentication gate, they hold the full power of that instance (tool execution, session read/write, configuration and credential access). For scenarios that need "restricted users", deploy OS-isolated instances and manage accounts yourself. This plugin's job is: **the authentication gate (who may enter) + interception and audit (who did what) — it does not and cannot implement authorization or isolation models**.

## How it works

```mermaid
flowchart LR
    B[Browser] --> G["dsh-auth-gateway gateway<br/>external port · inside the dsh process"]
    G --> C{"Auth check<br/>O(1) session table"}
    C -->|unauthenticated| U["API/XHR → 401<br/>page navigation → 302 /login<br/>WS upgrade → rejected"]
    C -->|2FA not passed| O["/otp/verify"]
    C -->|authenticated| F["Forward<br/>Host/Origin rewritten to loopback"]
    F --> W["dsh webserver<br/>127.0.0.1:internal port"]
```

- The gateway's lifecycle is bound to dsh: it starts/stops with dsh, no separate process;
- The bundle patch moves the webserver to a loopback port (external = `--port`, internal = external + 1), so remote clients cannot bypass the gateway and reach the backend directly;
- The gateway establishes client-side loopback trust while dsh's `__ModuleLoader__` loads the connection module, before Settings consumers start — this is the **single recorded security exception** (it intercepts only the connection registration; every other plugin passes through untouched). This compatibility layer does not replace login, the HTTP/WebSocket gates, or the server-side fence; see [TROUBLESHOOTING §1](docs/en/TROUBLESHOOTING.md);
- Auth state machine: `first deploy → initial-password login → onboarding (set a personal password) → login → (optional) OTP verification → session`; sessions that have not finished onboarding or 2FA can only reach their verification endpoints.

## Screenshots

<table>
<tr>
<td align="center"><img src="docs/assets/onboarding.png" width="480" alt="Onboarding page (set a personal password)"><br/>Onboarding (after initial-password login)</td>
<td align="center"><img src="docs/assets/login.png" width="480" alt="Login (with 2FA code)"><br/>Login (with 2FA code)</td>
</tr>
<tr>
<td align="center"><img src="docs/assets/login-success.png" width="480" alt="2FA login success"><br/>2FA login success</td>
<td align="center"><img src="docs/assets/otp-setup.png" width="480" alt="OTP setup (QR code)"><br/>OTP setup (QR code)</td>
</tr>
<tr>
<td align="center"><img src="docs/assets/settings-menu.png" width="480" alt="Settings menu (with Auth Settings entry)"><br/>Settings menu ("Auth Settings" entry)</td>
<td align="center"><img src="docs/assets/settings-auth.png" width="480" alt="Auth settings panel"><br/>Auth settings panel</td>
</tr>
</table>

## Quick start

1. Start `dsh web`: on first deployment an **initial password** is auto-generated and printed to the console (a prominent notice block); copy it and keep it safe;
2. Open the Web UI and log in with the initial password — you land on the **onboarding page**: set your own access password (at least 8 characters, mixed case or a special character; **mandatory** — all functionality stays locked until it is set). The initial password is one-time and invalidated once set;
3. After login you can visit `/otp/setup` to enable TOTP (scan the QR code or enter the secret manually, confirm with a verification code; backup codes are generated at the same time — store them safely);
4. Once OTP is enabled, login requires password + verification code (or a backup code);
5. Change password: visit `/login` (shows the change form when logged in), or use the "Auth Settings" panel.

## Configuration

The fields below are the `config` of the `dsh-auth-gateway` row in the bundle patch / profile patch (validated by Standard Schema):

| Field | Default | Meaning |
|---|---|---|
| `listenHost` / `listenPort` | `0.0.0.0` / `3080` | Gateway external listen address and port |
| `upstreamHost` / `upstreamPort` | `127.0.0.1` / `3081` | Internal webserver address and port |
| `basePath` | `/` | Reverse-proxy sub-path prefix (e.g. `/dsh`); **default `/` (root path)**. Charset is limited to `A-Za-z0-9._~/-`: `..`, `//`, quotes, whitespace and angle brackets are rejected (the value is embedded into page scripts and links, so it is allowlist-validated; a non-conforming value is refused at load). For sub-path deployment, set in the **deployer's profile patch**, not shipped with the plugin |
| `cookieName` | `dsh_auth` | Browsers do not isolate cookies by port. Give each gateway on the same hostname a distinct name (e.g. `dsh_auth_3081`) so signing in to one does not overwrite another's cookie. Use 1–128 RFC 6265 token characters. The prefixes `__Host-`, `__Secure-` and `__Http-` are rejected regardless of case; other names retain their original case. **The panel can change it at runtime**: its credential-record override takes precedence until restored. Only an actual name change revokes every session and clears both the old and new cookies, so every device must sign in again; saving the current name writes no record, and restoring the deployment config while the effective name is already the same only clears the override source; both keep sessions. |
| `cookieSecure` | `auto` | Whether the session cookie carries `Secure`. `auto`: add it for TLS requests (a reverse proxy forwards `X-Forwarded-Proto: https`); `true`: force it; `false`: disable it. Browsers reject the cookie when it is forced over plain HTTP. **The panel can change it at runtime**: its credential-record override takes precedence until restored |
| `publicPaths` | `['/oauth/callback']` | **Anonymous upstream handshake paths** (exact match, GET only). The default is exactly the dsh account-login callback: the platform returns the browser there via a cross-site top-level navigation, which can never carry the session cookie — behind the gate the feature is permanently unusable. Only exact absolute paths are accepted (no wildcards, no query string), same charset as `basePath` (`A-Za-z0-9._~/-`); an array or a comma-separated string both work and duplicates collapse; reserved paths (`/` and its alias `/index.html`, `/api*`, `/connect`, the gateway's own pages and the already-public static assets) are refused at load. Set `[]` to turn the exemption off. Entries match the **basePath-stripped** path (the same coordinate system as the upstream route), so a sub-path deployment must **not** prefix them. Trade-offs and boundaries: [SECURITY.md](docs/en/SECURITY.md#anonymous-upstream-handshake-paths); this field only covers the **callback leg** — on a non-loopback origin (domain / reverse proxy) the sign-in is refused by the upstream at the **starting** stage (`account: protocol`), independent of this setting, see [TROUBLESHOOTING §10](docs/en/TROUBLESHOOTING.md) |
| `apiPrefixes` | `[]` | Extra **API path prefixes** (`/api` itself always applies), for plugin endpoints whose clients cannot be distinguished by request headers alone (e.g. `/wallpaper-engine/*`, `/dsh-automation/*`). Matching unauthenticated requests return 401 JSON instead of 302 to the login page; this **changes only the response shape, not the authentication boundary** (it never grants anonymous access). Matched against the basePath-stripped path at whole-segment boundaries (`/wallpaper-engine` covers `/wallpaper-engine/x`, not `/wallpaper-engineX`). Array or comma-separated string, same charset as `basePath`; wildcards, query strings and the root `/` are rejected, duplicates and trailing slashes are normalized. Classification rules: [SECURITY.md](docs/en/SECURITY.md#response-shape-of-unauthenticated-refusals) |
| `trustedProxies` | `[]` | **Trusted-proxy rules** — decide which "source IP" the audit log and the per-address lockout / OTP rate limiting use: the gateway believes the ONE designated forwarding header (see `trustedProxyHeader` below) ONLY when the request's **direct socket peer** matches a rule, i.e. the header cannot be forged. Default `[]`: no forwarding header is ever believed (anti-spoofing; direct connections behave exactly as before). Rules accept **IPv4/IPv6 addresses, CIDR ranges** (e.g. `172.20.0.0/16`, which survives container re-addressing) and the **`loopback`** shorthand — comma- or newline-separated, at most 64, de-duplicated canonically. **Both the deployment config and the settings panel can set them**: a panel override is persisted through the credential record (current password required, fully audited), applies immediately and survives a restart, and the card offers the socket peer of the current connection as a one-click addition; saving the deployment list clears the override. An unlisted intermediate hop terminates the walk (list every hop), and a malformed entry falls back to the socket peer. See [SECURITY.md](docs/en/SECURITY.md#layered-brute-force-protection) and `lib/client-ip.js` |
| `trustedProxyHeader` | `x-forwarded-for` | **Which forwarding header is believed** (exactly one per deployment): `x-forwarded-for` (default — first untrusted hop from the right, matching an appending `$proxy_add_x_forwarded_for` config) or `x-real-ip` (for proxies that write only that header; `x-forwarded-for` is then NEVER read). A proxy that writes only one header passes the other through untouched from the client — believing both would let the client pick its own source and rotate it per request around the lockout, hence the either/or. **The proxy must overwrite or append the designated header** (`proxy_set_header X-Real-IP $remote_addr` / `$proxy_add_x_forwarded_for`). Deployment-level config (the settings card shows it read-only). |
| `minPasswordLength` | `8` | Minimum password length (4–128) |
| `requireMixedCase` / `requireSpecial` | `true` / `true` | Password complexity: mixed case OR special character |
| `maxLoginFailures` / `lockMinutes` | `5` / `5` | Password-failure lockout threshold and duration |
| `maxGlobalAuthAttemptsPerMinute` | `60` | Global auth-attempt rate cap |
| `maxOtpAttemptsPerMinute` | `10` | Per-source OTP/backup-code verification rate cap |
| `otpIssuer` / `otpPeriod` / `otpDigits` / `otpWindow` | `dsh-auth-gateway` / `30` / `6` / `1` | TOTP parameters (display name, period, digits, window) |
| `backupCodeCount` / `backupCodeLength` | `10` / `8` | Backup-code count and length |
| `updateCheck` | `false` | **Automatically** check for a new version when Auth Settings → About opens. Off by default: a fresh install makes no outbound request. Set `true` to also query the public npm registry's `latest` on open (the plugin's only outbound request — 6h success / 15min failure cache, 3s timeout, no credentials). Whatever this is set to, the panel's **check for updates** button can run a check on demand |
| `sessionPersistence` | `false` | Whether the session table survives a dsh restart. Off by default (sessions live in memory, so a restart signs everyone out). Set `true` to write the table to `$DSH_HOME/auth-gateway/sessions.json` (AES-256-GCM sealed, 0600, atomic) and restore unexpired entries at startup. **The panel can change it at runtime** (Auth Settings → Session persistence, current password required): its credential-record override takes precedence over the deployment config. The key file sits next to the ciphertext, so a whole-directory or whole-machine backup leak is a ticket leak — inject the master key through `DSH_AUTH_GATEWAY_MASTER_KEY` for real isolation. Changing the password or enabling/disabling OTP invalidates every ticket; see [SECURITY.md](docs/en/SECURITY.md) "Known limitations" |

## Security model

Authentication-state changes (enable/disable OTP, change password) always require a fully verified session: disabling OTP while 2FA is active additionally requires the current password plus a verification code or an unused backup code; sessions that have not completed 2FA cannot reach sensitive endpoints. OTP verification is replay-protected (accepted time-steps are recorded) and spoof-resistant (a forwarding header counts toward the source only when the direct peer matches a `trustedProxies` rule — i.e. it cannot be forged; by default it never counts, and the rules are editable in the settings panel). **The OTP secret is sealed with AES-256-GCM before it is written to disk** and can only be read with the master key — by default an auto-generated `auth-gateway/otp-master.key` (0600), or injected via `DSH_AUTH_GATEWAY_MASTER_KEY` (hex/base64, 32 bytes) to isolate disk disclosure. Login audit records only event kind, source IP and failure reason — never any credentials. The full threat model, known limitations and recovery paths are in [docs/en/SECURITY.md](docs/en/SECURITY.md).

## Documentation

| Doc | Content |
|---|---|
| [docs/en/INSTALL.md](docs/en/INSTALL.md)（[简体中文](docs/zh/INSTALL.md)） | Install, update, uninstall, credential reset — full step-by-step |
| [docs/en/NGINX-DEPLOYMENT.md](docs/en/NGINX-DEPLOYMENT.md)（[简体中文](docs/zh/NGINX-DEPLOYMENT.md)） | nginx deployment: bare-metal / subdomain / sub-path / Docker nginx container — four topologies with full config examples |
| [docs/en/SECURITY.md](docs/en/SECURITY.md)（[简体中文](docs/zh/SECURITY.md)） | Threat model, OTP security design, known limitations, recovery paths |
| [docs/en/DEPLOYMENT.md](docs/en/DEPLOYMENT.md)（[简体中文](docs/zh/DEPLOYMENT.md)） | Ports & listening, LAN deployment, HTTPS advice, nginx reverse proxy, troubleshooting |
| [docs/en/TROUBLESHOOTING.md](docs/en/TROUBLESHOOTING.md)（[简体中文](docs/zh/TROUBLESHOOTING.md)） | Real-world cases: Models page over domain, blocked native builds, bundle load failures, version-line credentials, cross-border tuning |
| [docs/en/TESTING.md](docs/en/TESTING.md)（[简体中文](docs/zh/TESTING.md)） | Unit tests, end-to-end (Playwright), API/WebSocket gate verification |
| [docs/adr/README.md](docs/adr/README.md) | Architecture Decision Records index — why the design is what it is, and what was rejected (Chinese only) |
| [docs/en/DEVELOPMENT.md](docs/en/DEVELOPMENT.md)（[简体中文](docs/zh/DEVELOPMENT.md)） | Architecture, build, development stats |

All docs are bilingual (简体中文 / English), except the ADR index — decision records are maintained in Chinese only.

## Acknowledgements

- **@adra2n** — implemented OTP two-factor authentication ([PR #1](https://github.com/xbzbing/dsh-auth-gateway/pull/1)) and added AES-256-GCM encryption at rest for the OTP secret with error classification ([PR #6](https://github.com/xbzbing/dsh-auth-gateway/pull/6));
- **@meowtech** — reported and initially implemented a fix for LAN browser settings becoming unavailable on newer dsh releases (rc8+ moved the configuration plane to loopback) ([PR #7](https://github.com/xbzbing/dsh-auth-gateway/pull/7)); that implementation (loader wrapping + provide hijacking) was later proven to break coexisting plugins, so this repository rewrote it with a minimal-intervention approach.
- **@LuckVd** — fixed the forwarded-request 401s caused by dsh ≥ 0.1.2 upstream browser authentication (BrowserAuth) ([PR #12](https://github.com/xbzbing/dsh-auth-gateway/pull/12)): reading the secret through the official `credentials` channel and minting an identical cookie for the loopback hop; after review, merged with the official-channel read, immediate re-mint on rotation, the deploy manifest and bilingual docs in place.
- **@pjj1234** — implemented the anonymous exemption for dsh account sign-in's OAuth callback path ([PR #29](https://github.com/xbzbing/dsh-auth-gateway/pull/29)): the new `publicPaths` setting (default: exempt `GET /oauth/callback`) keeps the platform's cross-site callback navigation from being turned away by the auth gate, fixing "account sign-in stalls at waiting for sign-in, then the platform keeps answering authorization failed (`ALREADY_CONSUMED`)" (see [docs/en/TROUBLESHOOTING.md](docs/en/TROUBLESHOOTING.md) §9); on merge this repository completed the basePath matching semantics plus the no-upstream-bearer tests and docs.
- **@sorchk** — fixed everyone being signed out when the gateway is re-applied ([PR #39](https://github.com/xbzbing/dsh-auth-gateway/pull/39)): after the old instance closes and drains in-flight requests, it hands still-valid sessions once, in-process, to the new instance that starts immediately afterwards; also implemented the configurable session cookie name `cookieName` (still `dsh_auth` by default), so multiple ports on one host can isolate their logins instead of overwriting each other. Before merge this repository added the reserved-prefix cookie check, effective persistence snapshots and boundary tests — see [ADR-0003](docs/adr/0003-inprocess-session-carry.md).
- **@longqingzhao** — reported unauthenticated non-`/api` plugin endpoints answering 302 to the login page, causing polling clients that follow the redirect to generate a request storm ([issue #40](https://github.com/xbzbing/dsh-auth-gateway/issues/40)), which led to the 401 fix in #41.

## Verification overview

- Unit & contract tests: `npm test` (covering basePath route/redirect/forward, PWA metadata pass-through, login audit, audit-log rotation/pruning, OTP security regressions, the sealed session-persistence table and the panel confirmation dialog, client contract, patch port derivation)
- Deploy pipeline: `npm run deploy` (syntax check → typecheck → full test suite → client artifact freshness → sync to DSH install dir → post-install verification)
- End-to-end against a real instance: `node scripts/e2e.mjs` (Playwright; login/2FA/password-change flows)
- Gate verification: `./scripts/verify.sh` (curl; 401/302/WS rejection/lockout)

See [docs/en/TESTING.md](docs/en/TESTING.md) for details.

## Model Experience

None — this package is an authentication carrier between the browser and the internal dsh webserver; it never enters any model request.

#### KV Cache effect

None — this package neither assembles nor sends provider requests.

## License

MIT
