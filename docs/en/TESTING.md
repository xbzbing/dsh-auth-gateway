# Testing Guide

> [简体中文](../zh/TESTING.md) | English

## Unit and contract tests

```bash
npm test
```

Written with node:test, covering:

| File | Coverage |
|---|---|
| `tests/gateway.test.mjs` | Auth gate (401/302/WS rejection), forwarding (Host/Origin rewrite, absolute-URI normalization), lockout/rate-limit/security events, session lifecycle, DNS-rebinding contract |
| `tests/otp.test.mjs` | TOTP algorithm (RFC 6238/4226), backup codes, OTP storage, OTP routes (enable/disable re-verification, replay protection, throttling, otpDigits), S1/S2 security regressions |
| `tests/basepath.test.mjs` | basePath routing/redirect/forward, PWA metadata and static-asset pass-through |
| `tests/locale.test.mjs` | Page language resolution (preference > Accept-Language > zh) |
| `tests/policy.test.mjs` | Password-strength policy matrix |
| `tests/config.test.mjs` | Config Schema validation (defaults, invalid values, boundaries) |
| `tests/plugin-contract.test.mjs` | Cordis plugin contract (loader normalize, Config validation, upstream-auth mode selection: a present registry selects the provider and never reads the dsh secret; no registry keeps the cookie fallback); startup reads the panel cookie-name override and actually uses it for the login Set-Cookie; VM contract for the LAN trust script (prefers the Cordis `Context.services` symbol host, falls back to legacy `ctx.reflect`, degrades when a host is missing or read-only, never rewrites `ctx.provide`, preserves the caller receiver, all arguments and return values, and restores the property shape) |
| `tests/patch-ports.test.mjs` | Bundle-patch port expression derivation (`--port` following); the remote-connection row is disabled by a field-level override only |
| `tests/client-contract.test.mjs` | Client bundle contract (loader registration, inject alignment, api inject face, no ctx, externals); anchors the cookie-name submit/click handlers for double-submit, basePath redirect, Escape/Tab capture and focus containment, and unit-tests the pure validation helper (invalid drafts never open the dialog) |
| `tests/cookie-name-panel.test.mjs` | Panel session-cookie name: rename/restore persistence and full revocation, no-op keeping sessions, redundant-override reset, concurrency and storage failures, restart survival, crash-window and legacy session-file compatibility, unknown-epoch refusal, A→B→A non-resurrection and the post-issue login-revocation recheck |
| `tests/session-persistence-panel.test.mjs` | Panel session persistence: the switch only opens the confirmation dialog (never applies directly), a wrong password keeps the dialog open, in-flight de-duplication, Escape/Tab takeover, degraded and terminal copy, audit events |
| `tests/session-carry.test.mjs` | Closes one gateway before starting another from the same module instance; checks session handover, rejection of invalid tickets, rejection when the cookie-name generation changed, and interaction with disk persistence. Does not exercise a live dsh reload |
| `tests/audit-log.test.mjs` | Audit-log file sink (JSONL appends, daily rotation, stale-file adoption after restart, 90-day pruning, archive-name collision suffixes, write-failure isolation, 0600/0700 modes) |
| `tests/auth.test.mjs` | Session-cookie primitives: `requestIsSecure` (TLS / X-Forwarded-Proto), cookie attributes, token parsing |
| `tests/session-store.test.mjs` | Session-table persistence: AES-256-GCM sealing (no plaintext token), 0600 atomic write, password/OTP/effective-cookie-name fingerprints and generation binding, discard on load failure, delete-on-off semantics, a failed revocation write invalidates the whole table |
| `tests/forward.test.mjs` | Hop-by-hop stripping on relayed responses (incl. the nginx intermittent empty-400 regression) and response relay; literal loopback matching in `isLoopbackAuthority` |
| `tests/upstream-auth.test.mjs` | BrowserAuth record validation, cookie minting and rotation, no-secret degradation, plus the end-to-end HTTP/WS loopback hop (the dsh ≤ 0.2.2 path) |
| `tests/upstream-provider.test.mjs` | The dsh ≥ 0.2.3 official authentication provider: random-credential comparison, forged-header stripping, registry probing, child-plugin registration and timeout, plus end-to-end HTTP/WS forwarding (no minted cookie, no credential on anonymous forwards) |
| `tests/rate-limit.test.mjs` | Three-layer brute-force state machine: global window, per-address lockout, OTP window and stale-entry pruning |
| `tests/cookie-secure.test.mjs` | `cookieSecure` auto/true/false policy normalization and effectiveness derivation (the panel-override cases live in `tests/gateway.test.mjs`) |
| `tests/paths.test.mjs` | `$DSH_HOME` path resolution and directory creation |
| `tests/version.test.mjs` | SemVer-subset comparison, repository normalization, `package.json` read |
| `tests/update-check.test.mjs` | npm registry check caching, in-flight coalescing, never throwing |
| `tests/update-notice.test.mjs` | Panel update-notice derivation and failure degradation |
| `tests/chromium-resolve.test.mjs` | Playwright chromium discovery across platform layouts |
| `tests/scripts-imports.test.mjs` | `node:` built-in import discipline in scripts and lib |
| `tests/uninstall.test.mjs` | The uninstall script removes only its own data and keeps unrelated logs |

## Build consistency

```bash
npm run build:check   # rebuilds the client bundle and asserts the artifact matches the source (guards against hand-edited artifacts)
```

## Browser end-to-end (Playwright, real instance)

Runs the full browser flow against a live instance (initial-password login → onboarding to set a personal password → homepage load → logout/login → weak-password/confirm validation → password change/re-login, asserting zero JS errors; **it really changes the password** — the final password is `PASSWORD-2`):

```bash
# Configured instance
BASE=http://127.0.0.1:8002 PASSWORD=your-password node scripts/e2e.mjs
# Fresh deployment: copy the initial password from the dsh console
BASE=http://127.0.0.1:8002 INITIAL_PASSWORD=<initial password from console> PASSWORD=your-password node scripts/e2e.mjs
```

The script distinguishes "fresh deployment (pass `INITIAL_PASSWORD`, goes through onboarding)" from "configured (direct login)"; requires a local playwright (`npm i -D playwright`) with chromium.

## API/WebSocket gate verification (curl)

```bash
BASE=http://127.0.0.1:8002 PASSWORD=your-password ./scripts/verify.sh
```

Covers: unauthenticated page navigation (302 with `Accept: text/html`) and plugin polling (401 with `Accept: */*`), full settings/login/change/logout flow, authenticated forwarding, **unauthenticated WebSocket upgrade rejection**, old-session revocation after a password change. **It really changes the password** (the final password is `PASSWORD-new`).

## Isolated instance (temporary DSH_HOME)

This plugin is developed against a local dsh environment; tests run on an isolated instance with `DSH_HOME` in a temp directory (create the profile under the same `DSH_HOME`, then delete that directory):

```bash
rm -rf /tmp/dsh-gw-home
DSH_HOME=/tmp/dsh-gw-home dsh plugin --profile shots add file:$PWD
# webStartup/webServer come from @deepseek-ai/dsh-web-app: add it to bundles BEFORE the
# plugin — the array order is the bundle-patch stacking order, and the plugin binds the
# internal webserver to N+1 by overriding web-app's webserver row
DSH_HOME=/tmp/dsh-gw-home node -e "const f='/tmp/dsh-gw-home/profiles/shots/package.json',j=require(f);j.dsh.profile.bundles=['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app','dsh-auth-gateway'];require('fs').writeFileSync(f,JSON.stringify(j,null,2)+'\n')"
DSH_HOME=/tmp/dsh-gw-home dsh plugin --profile shots install
DSH_HOME=/tmp/dsh-gw-home dsh --profile shots --port 8002 --no-open   # initial password printed to the console
```

## Screenshots (README demo images)

```bash
# Use a fresh instance, then:
node scripts/screenshots.mjs    # outputs to docs/assets/*.png
```

The script rebuilds credentials (logs in with the initial password, sets the demo password `DemoPass!1`, enables OTP) and is repeatable; it covers: onboarding (set a personal password), login (with 2FA), 2FA login success, OTP setup (QR), settings menu, auth settings panel.
