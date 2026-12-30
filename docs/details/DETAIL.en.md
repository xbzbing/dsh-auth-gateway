# dsh-auth-gateway

A Cordis plugin that puts an authentication gate in front of DeepSeek Harness Web: **password login, TOTP two-factor authentication, layered brute-force protection, session management, and login auditing**. The gateway owns the public port while the internal webserver stays bound to loopback, and every HTTP request and WebSocket upgrade passes the gate first — unauthenticated traffic never reaches the backend.

## Features

- **Password login**: a one-time initial password is generated on first deployment (printed to the console), then a guided flow sets your personal password (stored as an asynchronous scrypt hash);
- **TOTP two-factor authentication**: optional, compatible with Google Authenticator, Authy, 1Password and other mainstream authenticators, with one-time backup codes; the OTP secret is sealed with AES-256-GCM on disk, so a disk leak no longer exposes the second-factor root secret directly;
- **Real request interception**: unauthenticated API/XHR requests get 401 JSON, page navigations get 302 to the login page, and WebSocket upgrades are rejected outright; `apiPrefixes` declares additional API prefixes beyond `/api`; authenticated traffic is forwarded transparently (Host/Origin rewritten to loopback, compatible with the internal trust fence);
- **Layered brute-force protection**: per-source-IP lockout on password failures, plus a global rate limit and an independent OTP/backup-code limiter — login floods never block the event loop;
- **Session management**: in-memory 256-bit tokens with HttpOnly + SameSite=Strict cookies; changing the password or disabling OTP revokes every session. **Optional persistence** (off by default; the panel switch asks for the current password again) seals the session table into `$DSH_HOME/auth-gateway/sessions.json` with AES-256-GCM, so a dsh restart no longer signs everyone out — and the table is bound to the password, OTP and session-cookie name (including its monotonic generation), so changing a credential or the cookie name invalidates all of it, and reverting to an old name never restores old tickets;
- **Login auditing**: sign-ins, sign-outs, password changes, and brute-force alerts are persisted to disk (JSONL, rotated daily, kept 90 days), never containing any credential.

## Repository

Source, full documentation, and deployment guides on GitHub: <https://github.com/xbzbing/dsh-auth-gateway>
