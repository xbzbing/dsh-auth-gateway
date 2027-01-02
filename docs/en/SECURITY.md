# Security Model

> [简体中文](../zh/SECURITY.md) | English

This document describes the dsh-auth-gateway threat model, authentication security design, known limitations and recovery paths.

## Architecture overview

<p align="center">
  <img src="../assets/architecture-en.png" alt="dsh-auth-gateway architecture" width="880">
</p>

The gateway owns the external port and the internal webserver stays bound to loopback; every HTTP request and WebSocket upgrade passes the auth gate before being forwarded.

## Threat model

This plugin is designed for **remote-access authentication of dsh web**: the default threat is an attacker who can route to the external port but cannot read the local filesystem. Local users (who can read `$DSH_HOME`) are out of scope — the local trust model, equivalent to "logging into the machine's account grants full access".

| Attack surface | Protection |
|---|---|
| Unauthenticated remote calls to `/api` (create agents, run bash, read/write files) | Full gateway interception: unauthenticated requests get 401 / 302 / WS rejection and never reach the internal webserver |
| Password brute force (single source / rotating sources) | Per-source lockout (default 5 failures / 5 min) + global rate limit (60/min) + independent OTP throttle (10/min), three layers stacked |
| OTP code brute-force guessing | Per-source throttling + failures count toward the unified lockout; scrypt runs asynchronously, so floods never block the event loop |
| OTP replay (reusing the same code within its window) | Accepted time-steps are recorded (`lastCounter`, persisted); codes for the same or earlier steps are rejected |
| Session hijacking (cookie theft) | HttpOnly + SameSite=Strict; sensitive operations like disabling OTP or changing the password require full re-verification |
| DNS-rebinding / cross-site requests | The gateway cookie gate takes over (cross-site requests carry no session cookie and are rejected at the gateway); after the internal fence's duty shifts, Host/Origin are rewritten to loopback (see below). **Exception**: the upstream handshake path declared in `publicPaths` needs no session cookie — its protection rests on the upstream's own validation, see "Anonymous upstream handshake paths" |
| LAN browsers obtaining client loopback trust | The trust bootstrap is only served with the internal DSH index; external browsers must pass full gateway authentication before they get a page, the internal webserver still listens only on loopback, and the server-side privileged fence stays enabled |
| A local browser handoff opening the internal port | dsh's `openBrowser` opens `http://127.0.0.1:<internal port>/?token=…`, and the internal `frontend-static` accepts that launch token and mints a session cookie outright — **without the gateway password**. It is reachable only locally (the internal port listens on loopback alone) and falls under the local-trust model above, so it is not a vulnerability; it is nevertheless avoidable: pass `--no-open` at startup, or declare `--public-url` so the handoff targets the external origin (see [DEPLOYMENT.md](DEPLOYMENT.md)) |
| Storage disclosure (`$DSH_HOME` files read) | Passwords and backup codes are scrypt-hashed; **the OTP secret is AES-256-GCM encrypted** (reading it requires the master key — see "Known limitations") |
| First-deployment squatting | The initial password is auto-generated server-side (printed to the console, visible locally) — no "first-come-first-served" window; the initial password is a one-time credential and is invalidated after onboarding |

## Authentication security design

### State machine

```
first deployment (auto-generated initial password) → initial-password login → onboarding (mandatory personal password) → login (password)
  → (when OTP is enabled) OTP verification required → full session
  → (when OTP is disabled) full session directly
```

- **Sessions that have not completed 2FA** (sessions logged in after OTP was enabled): can only reach `/otp/verify`, `/otp/verify-backup` and the verification pages; settings, OTP management and password changes are all rejected (`otp-required`);
- **Sensitive operations** (enable/disable OTP, change password) require a fully verified session; **disabling OTP** additionally requires the current password plus a verification code or an unused backup code — a session alone is not enough to turn off the second factor;
- A successful login resets the failure counter; changing the password or disabling OTP revokes all sessions.

### TOTP implementation

- RFC 6238 / RFC 4226 standards (HMAC-SHA1, 6 digits, 30-second period — all configurable), constant-time comparison;
- Verification window ±1 step; accepted time-steps are recorded to prevent replay;
- Backup codes: scrypt-hashed, single-use, generated without confusable characters.

### OTP secret encryption (at rest)

The TOTP secret is the root key of the second factor: whoever holds it can generate any valid code. To stop a `$DSH_HOME` file disclosure from handing over that key directly, `otp-store.js` seals it with **AES-256-GCM** via `lib/otp-crypto.js` before writing `otp.json` (format `v1.<iv>.<tag>.<cipher>`, all hex) and decrypts it with the master key when reading. An unsealed record is treated as corrupt and refused (`otp-secret-corrupted`).

Master key (32 bytes) resolution priority:

1. The `DSH_AUTH_GATEWAY_MASTER_KEY` environment variable (hex or base64, 32 bytes); when set, it is used and no key file is written;
2. Otherwise an `auth-gateway/otp-master.key` is auto-generated on first OTP enable (0600, directory 0700), cached once per process.

When the key comes from an environment variable, it should live on an encrypted volume or in external key management (KMS / Docker secret etc.) to truly isolate disk disclosure — on the default auto-generated path the key and the ciphertext share a directory, so the local trust model is unchanged (a local user who can read `$DSH_HOME` can obtain both).

### Layered brute-force protection

| Layer | Mechanism | Covers |
|---|---|---|
| Global | Per-minute global budget (default 60) | Shared by password, OTP and backup-code verification |
| Source | Failure lockout (5 failures / 5 min) | Password and OTP failures count toward the same lockout |
| Source | Independent OTP window (10/min) | OTP/backup-code verification |

The source address (the audit `ip`, the per-address lockout key and the OTP window key) defaults to the socket peer (`req.socket.remoteAddress`). **A forwarding header is not "excluded from source determination" — it is believed only when it cannot be forged**: on a direct connection `x-forwarded-for` / `x-real-ip` are entirely client-controlled, so believing them would let a brute-forcer rotate forged addresses past the lockout and poison the audit trail; they carry the proxy's observation only when the **direct socket peer that sent them is itself unforgeable** (it matches a trusted-proxy rule). Rules live in **`trustedProxies`** (default `[]` = never believed, byte-for-byte the historical behaviour): entries may be IPv4/IPv6 addresses, **CIDR ranges** (e.g. `172.20.0.0/16`, which survives container re-addressing) or the `loopback` shorthand, at most 64 of them; **both the deployment config and the settings panel can set them** (a panel override is persisted through the credential record, applies immediately and survives a restart — the "Source IP & reverse proxies" card even offers the socket peer of the current connection as a one-click addition). **Each deployment believes exactly ONE forwarding header** (config `trustedProxyHeader`, default `x-forwarded-for`): with `x-forwarded-for` designated the chain is walked right to left and the first untrusted hop wins (a conforming proxy appends the real peer AFTER whatever the client sent, so a forged value is never reached); with `x-real-ip` designated only the value the proxy wrote is read and `x-forwarded-for` is NEVER consulted — a proxy that writes only one header passes the other through untouched from the client, so believing both would let the client choose its own source and rotate it per request around the lockout. **The proxy must overwrite or append the header it is designated** (`proxy_set_header X-Real-IP $remote_addr` / `$proxy_add_x_forwarded_for`); with no readable value, or an unparsable entry, the socket peer stands rather than a guess. Every hop between the client and the gateway must be listed (an unlisted hop terminates the walk). Anti-spoofing regressions live in tests/gateway.test.mjs; the rationale is in `lib/client-ip.js`. Lockout triggers and exhausted rate-limit windows log via `ctx.logger.warn` and broadcast a `dsh-auth-gateway/brute-force` event (`{kind: 'lockout'|'global-rate-limit'|'otp-rate-limit', ...}`, JSON payload, once per lockout/window). Auth events and brute-force alerts are also **persisted** to `$DSH_HOME/auth-gateway/log/audit.log` (JSONL, one `{ts, kind, ip, reason?, ...}` object per line, file mode 0600): the live file rolls over per local calendar day into `audit.log.<YYYY-MM-DD>`, archives are kept for 90 days and then deleted; on startup the existing file's mode is tightened and expired archives pruned, and graceful shutdown drains in-flight writes (only a hard crash can lose the single line being written); write failures degrade to a warning log with dedupe (the first failure reports immediately, a sustained failure reminds at most every 5 minutes with a silenced count attached, and recovery logs an info) and never affect the auth flow.

### Response shape of unauthenticated refusals

When the auth gate refuses a request (not signed in, onboarding pending, or OTP verification pending), it must distinguish a **browser page navigation** from an **API/XHR request**: only page navigations belong on a 302 to the login page. XHR/fetch follows a 302 automatically, receives the 200 HTML login page, and keeps polling; when a reverse proxy rate-limits `/login`, this amplifies into a redirect/429 storm. The decision affects only the **response shape** of the refusal, not the access-control boundary — refused requests never reach the upstream, and answering 401 instead of 302 never grants anonymous access.

The shape is chosen in this order (path already basePath-stripped):

1. The path is in the `/api` namespace (`/api` or a sub-path), or matches a configured `apiPrefixes` entry (whole-segment match: `/wallpaper-engine` covers `/wallpaper-engine/x`, not `/wallpaper-engineX`) → **401 JSON**;
2. If `Sec-Fetch-Mode` is present, `navigate` means page navigation (302); every other value means **401 JSON**, regardless of the remaining headers.
3. `X-Requested-With: XMLHttpRequest` (exact value, case-insensitive) → **401 JSON**. Other values do not decide the response.
4. If `Sec-Fetch-Dest` is present, `document`, `iframe`, `frame`, `embed`, or `object` means page navigation; any other destination means **401 JSON**.
5. If `Accept` is present, only an explicit `text/html` media range with no `q` parameter or a valid, nonzero weight means page navigation. `*/*`, `application/json`, and `text/html;q=0` alone each get **401 JSON**.
6. If no signal decides the response, keep the historical 302 redirect.

The 401 body is always `{ ok: false, error }` (`unauthenticated` / `onboarding-required` / `otp-required`) with `cache-control: no-store`; page navigations receive 302 with `Location` carrying the basePath. The `publicPaths` anonymous handshake forwards, gateway-owned routes such as `/login*`, and WebSocket upgrade rejection are unaffected. `apiPrefixes` is an explicit override for non-browser or special clients that cannot be classified by headers alone: a match answers 401 JSON even when the request looks like a page navigation.

### Forwarding and the fence

Before forwarding, the gateway rewrites `Host`/`Origin` to the loopback address: the internal trust fence's LAN trust list is sampled from the webserver's listening address, and since this plugin binds the webserver to `127.0.0.1`, LAN access would be 403'd internally without the rewrite. The rewrite is safe — the fence's remote-reachability duty has been taken over by the gateway cookie gate (cross-site/DNS-rebinding requests carry no session cookie and are rejected at the gateway).

The only exception is the `publicPaths` handshake forward: a loopback browser Host (`localhost` / `127.0.0.1` / `[::1]`) is kept as is, see the next section. Every forward (including the pre-gate public assets and the handshake paths) first deletes any browser-supplied `x-dsh-auth-gateway-credential` header, then attaches the gateway's own upstream credential where applicable, see "Relationship to the built-in dsh browser authentication".

### Anonymous upstream handshake paths

One **upstream handshake** path **does not pass the authentication gate**: `publicPaths` (default `/oauth/callback`, exact match, GET only). The reason is not convenience — this path **can only arrive anonymously**. The "sign in with a DeepSeek account" flow shipped in dsh 0.2.1-alpha.3 ends with the open platform navigating the browser back to `http://localhost:<port>/oauth/callback`. That is a **cross-site** navigation from `platform.deepseek.com`, and the browser does not attach the gateway's `SameSite=Strict` session cookie to it (which is also why "relax Strict to Lax" is the worse fix: it would put the session cookie onto every cross-site top-level navigation).

The boundaries of this exemption (all locked by tests):

- **One GET on this one exact path**: other methods on the same path, and any lookalike path (`/oauth/callback-x`), remain subject to the auth gate (302 for a page navigation, 401 for an API request); wildcards and query strings are rejected in configuration;
- **Entries are matched against the basePath-stripped path**: the same coordinate system as the upstream's registered route, so a sub-path deployment (e.g. `basePath: '/dsh'`) must **not** prefix them — `/dsh/oauth/callback` would never match and the exemption would fail silently (account login stuck at "waiting for sign-in", with no warning at all);
- **No upstream bearer**: the forward explicitly carries no upstream credential (neither a minted BrowserAuth cookie nor the provider header) — the same rule as public static assets (anonymous traffic must not carry a fully-privileged credential). On dsh ≤ 0.2.2 the callback is an exact route with no browser authentication; from 0.2.3 it is a `webserver/request` listener that runs **before** route admission, which needs no credential either;
- **Loopback Host kept** (required on dsh ≥ 0.2.3): the 0.2.3 callback listener only matches `Host === the browser origin that started the login` (for example an SSH-forwarded `127.0.0.1:8080`), so the usual rewrite to the internal port would make every callback miss. This forward therefore keeps the browser Host when it is `localhost` / `127.0.0.1` / `[::1]`, and rewrites any other Host as usual — a non-loopback Host can never be a valid callback origin (the upstream `loginOrigin` accepts loopback only) and on 0.2.3 it misses the callback listener and falls into ordinary routing (404 for a probe, 403 from the source policy for a browser's cross-site navigation). The dsh ≤ 0.2.2 callback route never reads Host, so keeping it changes nothing there;
- **The upstream owns the security**: dsh validates the callback with `state` + PKCE and only accepts a one-shot `authorize_id` it issued itself and that is still within its lifetime. The gateway validates nothing, keeps no state for the path, and mints no session for it;
- **It can be turned off**: `publicPaths: []` closes the exemption entirely, at the cost of making dsh account login unusable on that deployment (it stays on the API key route); note that account sign-in has an additional precondition — the browser origin must be a loopback http origin with an explicit port — so non-loopback entries were never in scope (see below).

In other words, the promise "unauthenticated traffic cannot reach the backend" narrows here to: **unauthenticated traffic can only reach an upstream-owned handshake endpoint**. That is a deliberate trade-off — without the exemption the feature is permanently unusable, and the exempted surface is one enumerable, auditable exact path.

Exempting this callback is only a **necessary, not sufficient** condition for account sign-in: when **starting** a sign-in the upstream additionally requires the browser origin to be a loopback http origin with an explicit non-zero port (`loginOrigin`), so on a domain / reverse-proxy entry the sign-in request is refused before `auth_init` (`account: protocol`) regardless of `publicPaths`. For triage and fixes see [TROUBLESHOOTING.md §10](TROUBLESHOOTING.md).

### Relationship to the built-in dsh browser authentication (dsh ≥ 0.1.2)

Starting with dsh 0.1.2, the internal webserver itself enforces BrowserAuth: the index page and `/api` demand either the process launch token (a one-shot `?token=` exchange) or a persistent, authority-bound signed cookie. The browser only holds the gateway's session cookie and can never complete the upstream token exchange — without handling this, every forwarded request would be answered 401 by the upstream. The gateway picks one of two paths by dsh version (decided at startup, never switched at runtime; see [ADR-0001](../adr/0001-official-authentication-provider.md)):

#### dsh ≥ 0.2.3-alpha.1: the official authentication provider

dsh 0.2.3 adds an authentication provider registry to Connection (from dsh 0.4.0-alpha.1 its service key is `connection:authentication`; older releases use `connection.authentication`); the official Token and remote-connection plugins both sign in through it. When the gateway finds the registry at startup:

- **It registers its own provider** from a child plugin that injects `connection` and the detected registry key (`connection:authentication`, or the legacy `connection.authentication`), and creates a gateway-owned owner Peer with `connection.createPeer({ principal: { kind: 'owner' } })`. Unloading the gateway withdraws the provider and the Peer with the child plugin;
- **Per-process random credential**: 32 random bytes generated on every plugin activation (including reloads), kept in memory only. Forwards that passed the password/OTP gate (HTTP and WS upgrades) carry the `x-dsh-auth-gateway-credential` header; the provider recognizes it with a constant-time comparison and returns the gateway's Peer;
- **No forgery**: every forward first deletes any browser-supplied header of that name; anonymous forwards (public assets, `publicPaths`) carry no credential;
- **No dsh secret is read**: `client-connection/browser-session` is not read and no dsh-format cookie is minted, so the gateway no longer depends on the Token package's private cookie format.

The Host/Origin rewrite and LAN trust stay: Connection's source policy still checks Host, and the client's `isLoopback` still looks only at the page address.

#### dsh ≤ 0.2.2: minting the BrowserAuth cookie (fallback path)

- **The secret is read through the official channel**: via the injected `credentials` service, reading the official `client-connection/browser-session` record (the same `ctx.credentials.readRecord` seam dsh's own BrowserAuth reads and writes; `kind: grant`, payload `version: 1`, 32-byte secret — the same acceptance criteria as dsh's `storedSecret`). It does not depend on the private `.credentials.yaml` file layout; a missing record (dsh ≤ 0.1.1) silently degrades to verbatim forwarding, matching the old behavior. Cache semantics: while no secret has ever been read (fresh deployment — dsh's Connection writes the record on activation, possibly after the gateway warmed) the cache retries every 2s and probes in the background, so forwarding carries the minted cookie as soon as the record appears; once a secret was seen, an asynchronous refresh every 60s follows rotation. Forwarded requests only ever touch the synchronous fast path.
- **The cookie exists only on the loopback hop**: the gateway uses that secret to mint a cookie identical in shape to dsh's own issuance for the rewritten loopback authority (`127.0.0.1:<internal port>`, matching how dsh derives the authority from the Host header): `dsh-auth-<b64url(sha256(authority))>` = `v1.<payload>.<HMAC-SHA256>`, 24h TTL (well under dsh's 30-day default cap). It is attached only to gate-passed forwards (HTTP and WS upgrades), never set in the browser, and is not attached to pre-gate public asset forwards (manifest/favicon/assets) either.
- **Rotation is followed immediately**: a minted cookie records the fingerprint of the secret it was minted with; the moment the secret changes (dsh-side rotation, or global revocation by deleting the record) the cookie is re-minted — or dropped — instead of 401ing on a stale cookie until the TTL lapses.

### Authenticated browser trust

The DSH client initializes `connection.isLoopback` from the page hostname and chooses the host or memory scope once when Settings starts. Accessed via a LAN IP, that value was `false`, so host-backed settings like Models, Credentials, Locale/Theme/Preferences got disabled client-side — even though the gateway already rewrites the server-side Host/Origin to loopback.

The gateway's browser trust has two layers:

- **Primary path (recorded security exception)**: `lib/lan-trust-script.js` is injected with the index page after the loader bootstrap and before any bundle registration. It wraps `loader.load` in a pass-through proxy that intercepts **only** the `@deepseek-ai/dsh-client-connection` registration; every other plugin passes through untouched. During connection's apply it temporarily replaces the shared Cordis service registry's `provide` method (preferring the `Context.services` symbol host, falling back to `ctx.reflect` on older hosts, and never assigning `ctx.provide`), captures the handle, and synchronously makes `isLoopback` true after apply returns. This is the project's only minimal intervention in dsh's internal loading path and is recorded as a security exception; see `AGENTS.md` and `docs/en/TROUBLESHOOTING.md` section 1 for its boundaries and rationale.
- **Fallback layer**: the client plugin (`client/src/index.jsx`) declares `connection` through the official inject seam and, at apply time, installs an always-true getter for `handle.isLoopback` on non-loopback LAN hostnames.

Neither layer changes authentication, HTTP/WS interception, Host/Origin rewriting, or the server-side privileged fence; external pages still must pass the full session gate (incl. onboarding/OTP), and the internal DSH must keep listening only on `127.0.0.1`.

## Known limitations

- **OTP secret encryption at rest**: the Base32 secret in `$DSH_HOME/auth-gateway/otp.json` is AES-256-GCM encrypted (lib/otp-crypto.js) and requires the master key to read. The master key comes from the `DSH_AUTH_GATEWAY_MASTER_KEY` environment variable (hex/base64) or an auto-generated `auth-gateway/otp-master.key` (0600) created on first enable; this is still the local trust model — a local user who can read `$DSH_HOME` can obtain the key too, so put the master key on an encrypted volume or in external key management to truly isolate disk disclosure;
- **Plaintext HTTP (transport layer)**: passwords and cookies travel in cleartext on the network. This is a transport problem — the gateway's session cookie supports the `Secure` attribute (config `cookieSecure`, default `auto`): once the connection is TLS (a reverse proxy terminating TLS and forwarding `X-Forwarded-Proto: https`), the attribute is added automatically and browsers only send the cookie back over the encrypted link; `true` forces it (deployments behind a TLS proxy that does not forward the protocol header) — note that on plain HTTP forcing it makes browsers refuse to store the cookie and logins fail **loudly rather than silently downgrading** (the gateway also warns on the dsh console for every such login, pointing at TLS or back to `auto`); `false` opts out explicitly. **The panel can change it at runtime** (Auth Settings → Cookie Security): the override persists in the credential record and takes precedence over the deployment config; “Restore deployment config” drops it back to the patch value — so arming Secure when a TLS proxy goes live needs no patch edit or restart. The switch takes effect **immediately**: on a successful save the gateway reissues the caller's own session cookie under the new policy (same token, attribute changed), so the next request already follows the new mode — but browsers only let a **secure origin** overwrite an existing Secure cookie: if you choose “off” from a plaintext entry while a Secure cookie from an earlier HTTPS visit is still stored, the browser refuses the overwrite and the server cannot tell, so the panel tells you to repeat the change from an HTTPS entry or clear the site's cookies; conversely, choosing “force on” from a plaintext entry is **blocked by both the panel and the server** with an explanation (forcing Secure would break every login on that entry; the server answers `force-secure-requires-tls` to direct calls too). Secure only stops the cookie from travelling on a cleartext link — it does not encrypt the request itself; eliminating the cleartext exposure still requires TLS (reverse proxy or certificate, see DEPLOYMENT.md);
- **OTP-enable permission (DoS surface)**: `/otp/enable` and `/otp/verify-setup` only require any valid session — enabling 2FA is a user action (no deployment switch). If a password leaks, an attacker could log in with it and bind their own authenticator, locking out the real user. This is not credential theft; it is mainly a DoS surface. Mitigation: enabling OTP **revokes all sessions** (including the enabler's own, forcing re-login under the 2FA policy); a future direction is requiring password re-verification when enabling;
- **Anonymous upstream handshake endpoint (`publicPaths`)**: the default exempts exactly one path, `GET /oauth/callback`. It does not pass the authentication gate and is **not written to the audit log** (the same rule as public static assets); its security rests entirely on the upstream's own validation (`state` + PKCE + a one-shot `authorize_id`). The exempted surface is enumerable, GET-only, and can be closed with `publicPaths: []`. Entries match the basePath-stripped path, and **reserved paths** (`/`, `/api*`, `/connect`, the gateway's own pages and the already-public static assets) are refused at load. See "Anonymous upstream handshake paths";
- **Sessions are in-memory by default**: everyone is logged out on dsh restart (must log in again; with OTP enabled, 2FA must be redone). Persistence is **optional** (config `sessionPersistence: true`, or the "Auth Settings → Session persistence" switch, whose change always opens a confirmation dialog asking for the current password): the table is written to `$DSH_HOME/auth-gateway/sessions.json`, sealed with the same AES-256-GCM master key as the OTP secret, 0600 and atomically; unexpired entries are restored at startup and everything else is dropped. **Risk**: the key file sits next to the ciphertext, so a whole-directory or whole-machine backup leak is a ticket leak (valid for up to 30 days); real isolation requires injecting the master key through `DSH_AUTH_GATEWAY_MASTER_KEY` (key never on disk);
- **Revocation semantics with persistence**: changing the password, enabling/disabling OTP or changing the session-cookie name invalidates the whole table — the file records fingerprints of the password, OTP binding, effective cookie name and its monotonic generation; any mismatch discards and deletes it, so a revocation whose write failed, a crash before revocation, or a later revert to an old name (A → B → A) can never resurrect old tickets. Legacy files without a cookie-name binding restore only while the effective name equals the deployment config and the generation is still 0, never under a panel override or after any rename/reset. A single logout whose write fails invalidates the file; if that fails too it answers 500 (error code `session-revoke-failed`) stating the revocation was not durable, and both the login page and the panel surface that instead of a clean sign-out. Turning persistence off deletes the session file; when the delete fails the panel says the tickets may still be on disk, and a retry really deletes (it never short-circuits into success);
- **Never persisted, and the master-key rule**: a session that still owes onboarding and a binding in progress are never persisted, and nothing is persisted while the initial password is still in use **or while no password record exists at all** (i.e. right after `dsh-auth-gateway-reset`) — a reset must invalidate the tickets issued before it. A session write **never** mints a master key while `otp.json` exists (that would silently invalidate the OTP ciphertext and mask a diagnosable "master key missing" as "ciphertext corrupted");
- **Which sessions survive a gateway reload**: in-memory handover requires the old gateway to drain its requests and finish disposal before the new gateway is applied using the same module instance. Only the next restore in the same home can use the short-lived snapshot. The listen address, port, base path, cookie name/generation and password/OTP binding must match. Missing, initial or unreadable credentials prevent handover. A valid snapshot restores only unexpired tickets and is never merged with an older file. After a process restart, or without a valid snapshot, the persistence setting determines whether the gateway restores from the sealed file. With persistence off, users must sign in again and the gateway attempts to remove any leftover file. A reinstall or upgrade is not guaranteed to preserve sessions; see [ADR-0003](../adr/0003-inprocess-session-carry.md) (Chinese);
- **The panel switch is a security-sensitive write**: beyond a fully verified session it requires the current password (wrong passwords count into the shared per-address lockout, and an address that is already locked is refused **before** the password check) and is audited (`session-persistence-change` / `-change-failed`). Design trade-offs, the credential binding and the failure semantics are in [ADR-0002](../adr/0002-session-persistence.md) (Chinese);
- **No distributed protection**: the global rate limit counts per process; multi-instance deployments or distributed attackers can spread requests.
- **Multiple instances on one host sharing a cookie name sign each other out**: browsers isolate cookies by hostname, **not by port**. Several gateway instances on the same host (`as:3080`, `as:3081`, including separate containers) that keep the default `dsh_auth` overwrite each other's session cookie — logging in to one appears to log you out of the other. Give each instance its own `cookieName` (e.g. `dsh_auth_3081`); all entries into the *same* instance (different reverse-proxy ports fronting one dsh) must keep the same name because they share one session table.
- **Panel-writable session cookie name (cookieName)**: the Session cookie name card lets **any authenticated session** change the name. The override is persisted in the credential record, takes precedence over the deployment config and can be restored to it. Only an actual change of the effective name revokes every session (including the caller's) and expires both the old and new cookies: this browser returns to the login page and other devices sign in again on their next visit. Saving the current name writes no record and revokes nothing; restoring the deployment config only clears the override, and if the effective name is unchanged (e.g. the override already equals the deployment name) it changes only the source, revokes nothing and keeps the generation. Names keep the config validation (RFC 6265 tokens, reserved prefixes refused), and changes and failures are audited (`cookie-name-change` / `-change-failed`). With persistence enabled, a successful revocation deletes `sessions.json`, and the session file is also bound to the effective cookie name and its monotonic generation (incremented and persisted on every effective rename or reset, even after the override is cleared), so a crash after a rename, a failed revocation or a later reset back to the old name cannot restore old tickets; if the credential record is unreadable or invalid, the gateway falls back to the deployment config and refuses new renames with 500 `epoch-unavailable` (repair or delete the `dsh-auth-gateway/cookie-name` record, delete any leftover `sessions.json`, and restart), while a disk failure keeps the explicit `session-revoke-failed` semantics. On multi-user deployments any user can use this to sign everyone out. An in-flight login rechecks its freshly issued token before replying; if a rename has already revoked it, the server answers 409 `login-interrupted` instead of sending a dead cookie.
- **Panel-writable deployment policy (cookieSecure)**: the Cookie Security card lets **any authenticated session** change `cookieSecure` (including setting it to `false`, which turns off transport protection) — a deliberate runtime convenience, but it means that on multi-user deployments any user can affect the transport policy for everyone; single-user LAN deployments are unaffected. Every change is audited (`cookie-secure-change`); if a multi-user deployment needs a stricter gate, lock it via the deployment composition instead (see DEPLOYMENT.md).
- **Outbound network request (new-version check)**: this is the plugin's **only** outbound connection, and it is **off by default** — a fresh install, and every panel open, makes no network call. Exactly two things trigger one: (1) a signed-in user pressing **check for updates** on the Auth Settings → About card (that user's own explicit intent, and the only trigger under the default config); or (2) the operator setting `updateCheck: true`, which makes opening the panel check **automatically**. The request is one GET to the public npm registry (`https://registry.npmjs.org/dsh-auth-gateway/latest`, 3s timeout) carrying no credentials, session cookie or instance identifier — but **your deployment's egress IP is visible to the registry**. Results and failures are cached in memory (6h success, 15min failure), and repeated manual clicks additionally honour a 5s floor so they cannot become a request flood; an unreachable registry makes the panel say "update check unavailable" rather than error out, and neither the auth nor the forwarding path is affected. The running version and repository link come from the local `package.json` with **no network involved**.

## Recovery paths

When you forgot the password, lost the authenticator, or hit the DoS surface above (local access required):

```bash
# Clear the password record (equivalent to dsh-auth-gateway-reset below)
rm -f "$DSH_HOME/auth-gateway/password.json"
# If the authenticator was lost, clear the OTP binding too
rm -f "$DSH_HOME/auth-gateway/otp.json"
# If the OTP master key is lost (or you want to drop encryption entirely):
# delete the key file; a new key is generated when OTP is re-enabled
rm -f "$DSH_HOME/auth-gateway/otp-master.key"
```

> **A lost master key = undecryptable OTP**: if the master key was injected via `DSH_AUTH_GATEWAY_MASTER_KEY` and that value can no longer be recovered, the ciphertext in `otp.json` cannot be decrypted and every 2FA verification fails. In that case delete `otp.json` (and `otp-master.key` if present), restart, and rebind the authenticator; deleting `otp.json` does not affect password login.
>
> The decryption path **never silently regenerates the key**: if `otp.json` holds a `v1.` sealed ciphertext but neither an env master key nor `otp-master.key` exists, startup decryption throws an explicit `master key missing` and stops — instead of writing a fresh key file that would not match the ciphertext and hide the root cause. This is the typical backup-restore scenario: only `otp.json` was restored while the key was lost — restore `otp-master.key` too (or re-set the env master key), or delete `otp.json` and rebind. Auto-generation only happens on **first OTP enable (the seal path)**.

#### HTTP responses when OTP ciphertext decryption fails

A decryption failure does not bubble up as a bare `500 internal error` (text/plain); a JSON error code is returned instead so clients/ops can localize the problem:

| Error code | HTTP | Trigger | Suggested fix |
| --- | --- | --- | --- |
| `otp-master-key-missing` | 503 | `otp.json` holds a `v1.` ciphertext but neither an env master key nor `otp-master.key` exists | Restore `otp-master.key` / set `DSH_AUTH_GATEWAY_MASTER_KEY`, or delete `otp.json` and rebind |
| `otp-master-key-invalid` | 500 | `DSH_AUTH_GATEWAY_MASTER_KEY` or `otp-master.key` exists but is not 32 bytes | Fix the master key value (hex/base64-encoded 32 bytes) |
| `otp-secret-corrupted` | 500 | Ciphertext format damaged, tampered with, or sealed with a **different master key** (e.g. the key was rotated by mistake) | Restore the master key matching the ciphertext, or delete `otp.json` and rebind |

Both error classes carry a `message` field with actionable hints; login/OTP-disable no longer returns an undifferentiated 500.

The plugin package ships the `dsh-auth-gateway-reset` reset command (deletes only password.json; linked into the profile's `node_modules/.bin` at install, not on PATH by default — use the full path or `export PATH="$HOME/.dsh/profiles/<profile>/node_modules/.bin:$PATH"` first):

```bash
~/.dsh/profiles/web/node_modules/.bin/dsh-auth-gateway-reset
```

> `$DSH_HOME` defaults to `~/.dsh` (i.e. `$HOME/.dsh`) and can be overridden with an environment variable; dsh and the plugin read the same value.

After clearing, **restart dsh web**: the plugin generates a new initial password and prints it to the console at startup; log in with it and complete onboarding to set a personal password (the plugin has no "set password" page — without a restart after the reset you cannot log in).

## Security event contract

`ctx.emit('dsh-auth-gateway/brute-force', payload)`, payload:

| kind | fields |
|---|---|
| `lockout` | `sourceAddress`, `maxFailures`, `lockedUntil` |
| `global-rate-limit` | `limit`, `windowSeconds` |
| `otp-rate-limit` | `sourceAddress`, `limit`, `windowSeconds` |

Broadcast once per lockout / per time window.
