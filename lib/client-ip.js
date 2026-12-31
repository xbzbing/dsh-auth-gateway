/**
 * Client source-address resolution behind trusted reverse proxies.
 *
 * Every source decision in the gateway (the audit-log `ip`, the per-address
 * lockout key, the OTP window key) comes from one place: {@link resolveClientIp}.
 * The security property it defends is simple —
 *
 *   **a forwarding header may only be believed when the client cannot forge it.**
 *
 * On a direct connection `x-forwarded-for` / `x-real-ip` are fully
 * client-controlled, so believing them would let a brute-forcer rotate fake
 * addresses past the lockout and poison the audit trail. Behind a reverse
 * proxy the socket peer IS the proxy, and a conforming proxy overwrites or
 * appends the header (nginx `$proxy_add_x_forwarded_for` appends the real
 * peer AFTER whatever the client sent) — the header then carries information
 * the client cannot fake. So the question is never "may a forwarded header
 * count?" but "is the peer that sent it trusted?". That is exactly what the
 * `trustedProxies` rule list answers.
 *
 * Rules (config field and panel card share this format):
 *
 *   127.0.0.1            a single address (IPv4 or IPv6 literal)
 *   172.20.0.0/16        a CIDR range — survives Docker re-addressing, so a
 *                        container IP drift does not silently disable trust
 *   loopback             shorthand for the whole loopback family
 *                        (127.0.0.0/8, ::1, and the mapped 127.0.0.1)
 *
 * ONE header per deployment is believed (config `trustedProxyHeader`, default
 * `x-forwarded-for`) — never both: a proxy that only writes one header passes
 * the other through untouched from the client, so believing both would let the
 * client pick whichever header the proxy did not overwrite. The designated
 * header must be one the proxy overwrites (`proxy_set_header X-Real-IP
 * $remote_addr`) or appends to (`$proxy_add_x_forwarded_for`).
 *
 * Resolution, once the peer matches a rule:
 *
 * 1. `x-forwarded-for` (the default): the chain is walked RIGHT TO LEFT and
 *    the first hop that is not itself a trusted proxy wins — that is the
 *    address the trusted proxy actually observed. A forged prefix sits LEFT of
 *    the proxy-appended real address and is never reached.
 * 2. `x-real-ip` (when designated): the single value the proxy wrote
 *    (rightmost segment when it somehow repeats).
 * 3. no value, or an unparsable one → the socket peer.
 *
 * A malformed hop stops the walk and falls back to the socket peer rather
 * than guessing. An empty rule list (the default) never reads any header —
 * byte-for-byte the historical behaviour.
 *
 * Zero dependencies: `node:http` shapes and `node:net` only.
 */

import { isIP } from 'node:net'

/** Upper bound on rules: they are re-validated on every panel save and their
 *  text is echoed into the audit reason, so an unbounded list would be a
 *  payload amplifier. */
export const MAX_TRUSTED_PROXIES = 64

/**
 * Canonical spelling of an IP literal, for equality checks only.
 *
 * Brackets, IPv6 case/compression and IPv4-mapped IPv6 (`::ffff:127.0.0.1`
 * is how Node spells an IPv4 peer on a dual-stack socket) all collapse to one
 * spelling. WHATWG's URL parser does the IPv6 canonicalization for us — but
 * it serializes the mapped form as hex (`::ffff:7f00:1`), so the mapped forms
 * are folded back to dotted IPv4 BEFORE it runs.
 *
 * @param {unknown} value
 * @returns {string|null} canonical address, or null when `value` is not an IP literal
 */
export function canonIp(value) {
  if (typeof value !== 'string') return null
  let addr = value.trim().toLowerCase()
  if (addr === '') return null
  if (addr.startsWith('[') && addr.endsWith(']')) addr = addr.slice(1, -1)
  // Link-local scope zone (fe80::1%eth0) is a local interface detail, not
  // part of the address identity.
  const zone = addr.indexOf('%')
  if (zone !== -1) addr = addr.slice(0, zone)
  if (addr === '') return null
  // IPv4-mapped IPv6, dotted spelling: ::ffff:127.0.0.1
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(addr)
  if (mapped !== null) return isIP(mapped[1]) === 4 ? mapped[1] : null
  // IPv4-mapped IPv6, hex-hextet spelling: ::ffff:7f00:1
  const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(addr)
  if (mappedHex !== null) {
    const hi = Number.parseInt(mappedHex[1], 16)
    const lo = Number.parseInt(mappedHex[2], 16)
    const dotted = `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`
    return isIP(dotted) === 4 ? dotted : null
  }
  if (isIP(addr) === 4) return addr
  if (isIP(addr) === 6) {
    let canon = addr
    try {
      canon = new URL(`http://[${addr}]`).hostname.slice(1, -1)
    } catch {
      // isIP already vouched for the literal; keep the lowered spelling.
    }
    // Fold IPv4-mapped IPv6 (::ffff:0:0/96) to dotted IPv4 AFTER the URL
    // canonicalization: WHATWG emits the mapped form as hex groups
    // (`0:0:0:0:0:ffff:127.0.0.1` → `::ffff:7f00:1`), so folding only the
    // pre-canonical spellings left canonIp NON-IDEMPOTENT — normalize() then
    // produced a rule its own validator rejected on the next pass (config
    // validated, the gateway constructor threw).
    const value = ipv6ToBigInt(canon)
    if (value >> 32n === 0xffffn) {
      const dotted = bigToIpv4(value & 0xffffffffn)
      if (isIP(dotted) === 4) return dotted
    }
    return canon
  }
  return null
}

/** @param {string} dotted - validated IPv4 @returns {bigint} */
function ipv4ToBigInt(dotted) {
  const [a, b, c, d] = dotted.split('.').map(Number)
  return (BigInt(a) << 24n) | (BigInt(b) << 16n) | (BigInt(c) << 8n) | BigInt(d)
}

/** @param {bigint} value @returns {string} dotted quad */
function bigToIpv4(value) {
  return [`${(value >> 24n) & 0xffn}`, `${(value >> 16n) & 0xffn}`, `${(value >> 8n) & 0xffn}`, `${value & 0xffn}`].join('.')
}

/**
 * @param {string} canon - WHATWG-canonical IPv6 (at most one `::`)
 * @returns {bigint} 128-bit address
 */
function ipv6ToBigInt(canon) {
  const parts = canon.split('::')
  const head = parts[0] === '' ? [] : parts[0].split(':')
  const tail = parts.length > 1 && parts[1] !== '' ? parts[1].split(':') : []
  const groups = parts.length > 1
    ? [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail]
    : head
  let value = 0n
  for (const group of groups) value = (value << 16n) | BigInt(Number.parseInt(group, 16) || 0)
  return value
}

/** @param {bigint} value @returns {string} canonical IPv6 literal */
function bigToIpv6(value) {
  const groups = []
  for (let shift = 112n; shift >= 0n; shift -= 16n) groups.push(((value >> shift) & 0xffffn).toString(16))
  const canon = canonIp(groups.join(':'))
  return canon ?? groups.join(':')
}

/**
 * Parse ONE rule of the trusted list into a matcher.
 *
 * @param {string} entry - '1.2.3.4', '172.20.0.0/16', '::1', 'fd00::/8', 'loopback'
 * @returns {{text: string, test: (version: 4|6, address: bigint) => boolean}|null}
 */
function parseRule(entry) {
  const text = entry.trim()
  if (text === '') return null
  if (text.toLowerCase() === 'loopback') {
    return {
      text: 'loopback',
      test: (version, address) => (version === 4 && address >> 24n === 127n) || (version === 6 && address === 1n),
    }
  }
  const slash = text.indexOf('/')
  const addrPart = slash === -1 ? text : text.slice(0, slash)
  const prefixPart = slash === -1 ? null : text.slice(slash + 1)
  const canon = canonIp(addrPart)
  if (canon === null) return null
  const version = canon.includes(':') ? 6 : 4
  const bits = version === 4 ? 32 : 128
  let prefix = bits
  if (prefixPart !== null) {
    if (!/^\d{1,3}$/.test(prefixPart)) return null
    prefix = Number(prefixPart)
    if (prefix > bits) return null
  }
  const address = version === 4 ? ipv4ToBigInt(canon) : ipv6ToBigInt(canon)
  const mask = prefix === 0 ? 0n : ((1n << BigInt(prefix)) - 1n) << BigInt(bits - prefix)
  const network = address & mask
  const canonical = version === 4
    ? `${bigToIpv4(network)}${prefixPart === null ? '' : `/${prefix}`}`
    : `${bigToIpv6(network)}${prefixPart === null ? '' : `/${prefix}`}`
  return { text: canonical, test: (v, addr) => v === version && (addr & mask) === network }
}

/**
 * Validate and normalize the `trustedProxies` value — the ONE spelling the
 * config schema, the panel card and the credential record all share. Accepts
 * an array or a comma/newline-separated string.
 *
 * @param {unknown} [value]
 * @returns {string[]} canonical, de-duplicated rules (default `[]`)
 * @throws {TypeError} when an entry is not an address / CIDR / 'loopback'
 */
export function normalizeTrustedProxies(value) {
  if (value === undefined || value === null) return []
  const list = typeof value === 'string' ? value.split(/[\n,]/) : value
  if (!Array.isArray(list)) {
    throw new TypeError('dsh-auth-gateway: trustedProxies must be an array of rules '
      + '(or a comma/newline-separated string)')
  }
  const out = []
  for (const entry of list) {
    if (typeof entry !== 'string' || entry.trim() === '') {
      // Stray empties ('' or 'a, b,') are typos, not "no proxies": fail loud
      // at load instead of silently trusting nothing (same strictness as the
      // sibling list fields `publicPaths` / `apiPrefixes`).
      throw new TypeError('dsh-auth-gateway: trustedProxies entries must be non-empty rules '
        + "(address, CIDR like '172.20.0.0/16', or 'loopback')")
    }
    const rule = parseRule(entry)
    if (rule === null) {
      throw new TypeError(`dsh-auth-gateway: trustedProxies entry ${JSON.stringify(entry)} is not a valid rule `
        + "(IPv4/IPv6 address, CIDR such as '172.20.0.0/16', or 'loopback'; "
        + 'an IPv4-mapped prefix folds to IPv4, so write the IPv4 CIDR)')
    }
    if (!out.includes(rule.text)) out.push(rule.text)
  }
  if (out.length > MAX_TRUSTED_PROXIES) {
    throw new TypeError(`dsh-auth-gateway: trustedProxies accepts at most ${MAX_TRUSTED_PROXIES} rules (got ${out.length})`)
  }
  return out
}

/**
 * Compile rules into a matcher. Parsing is pure, so callers may compile once
 * and reuse; {@link resolveClientIp} memoizes a single entry for the common
 * case of one live list.
 *
 * @param {string[]} rules - canonical rules from {@link normalizeTrustedProxies}
 * @returns {{test: (address: unknown) => boolean}}
 */
export function compileProxyRules(rules) {
  const matchers = []
  for (const entry of rules) {
    const rule = parseRule(String(entry))
    if (rule === null) throw new TypeError(`dsh-auth-gateway: invalid trusted proxy rule ${JSON.stringify(entry)}`)
    matchers.push(rule)
  }
  return {
    test(address) {
      const canon = canonIp(address)
      if (canon === null) return false
      const version = canon.includes(':') ? 6 : 4
      const value = version === 4 ? ipv4ToBigInt(canon) : ipv6ToBigInt(canon)
      return matchers.some((rule) => rule.test(version, value))
    },
  }
}

/** Single-entry memo: the live list changes only on a panel save, and every
 *  request in between would otherwise re-parse the same few strings. */
let memoRules = null
let memoMatcher = null

/** @param {string[]} rules */
function matcherFor(rules) {
  const key = rules.join('\n')
  if (key !== memoRules) {
    memoRules = key
    memoMatcher = compileProxyRules(rules)
  }
  return memoMatcher
}

/**
 * @param {unknown} address - socket peer or chain entry
 * @param {string[]} trusted - canonical rule list
 * @returns {boolean} whether `address` matches a trusted-proxy rule
 */
export function isTrustedProxy(address, trusted) {
  if (!Array.isArray(trusted) || trusted.length === 0) return false
  return matcherFor(trusted).test(address)
}

/**
 * Parse ONE entry of a forwarding header: a bare IP, `1.2.3.4:5678` (some
 * proxies append the port) or `[2001:db8::1]:443`.
 *
 * @param {unknown} raw
 * @returns {string|null} canonical address, or null when the entry is not one
 */
function parseChainEntry(raw) {
  if (typeof raw !== 'string') return null
  const entry = raw.trim()
  if (entry === '') return null
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(entry)
  if (bracketed !== null) return canonIp(bracketed[1])
  const withPort = /^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/.exec(entry)
  if (withPort !== null) return canonIp(withPort[1])
  return canonIp(entry)
}

/** The forwarding headers a deployment may designate as its ONE trusted source. */
export const PROXY_HEADERS = ['x-forwarded-for', 'x-real-ip']

/**
 * Validate `trustedProxyHeader` — exactly one header is believed per
 * deployment (see {@link resolveClientIp} for why believing both is unsafe).
 *
 * @param {unknown} [value] - omitted/null → the default header
 * @returns {'x-forwarded-for'|'x-real-ip'}
 * @throws {TypeError} for anything else
 */
export function normalizeProxyHeader(value) {
  if (value === undefined || value === null) return 'x-forwarded-for'
  if (typeof value === 'string') {
    const header = value.toLowerCase()
    if (header === 'x-forwarded-for' || header === 'x-real-ip') return header
  }
  throw new TypeError(
    `dsh-auth-gateway: trustedProxyHeader must be one of ${PROXY_HEADERS.join(' / ')} (got ${JSON.stringify(value)})`,
  )
}

/** @param {unknown} value @returns {string} one header's value, '' when absent */
function headerValue(value) {
  if (Array.isArray(value)) return value.join(', ')
  return typeof value === 'string' ? value : ''
}

/**
 * Source address of a request — the ONE spelling used for the audit `ip`,
 * lockout keys and OTP windows.
 *
 * @param {{socket?: {remoteAddress?: string|null}, headers?: Record<string, unknown>}} req
 *   an `http.IncomingMessage`-shaped request
 * @param {string[]} [trustedProxies=[]] - canonical rules; empty → the socket
 *   peer is always returned and no forwarding header is ever consulted
 * @param {'x-forwarded-for'|'x-real-ip'} [header='x-forwarded-for'] - the ONE
 *   header this deployment designated as trustworthy (config
 *   `trustedProxyHeader`); the other is never read
 * @returns {string} the client address, or 'unknown' when the socket has none
 */
export function resolveClientIp(req, trustedProxies = [], header = 'x-forwarded-for') {
  const peer = req.socket?.remoteAddress ?? null
  if (peer === null || peer === '') return 'unknown'
  // No rules configured, or a peer no rule matches: the historical rule —
  // the header is client-controlled here and never counts.
  if (!Array.isArray(trustedProxies) || trustedProxies.length === 0) return peer
  if (!matcherFor(trustedProxies).test(peer)) return peer

  // The peer is a trusted proxy AND this is the header the deployment
  // designated as trustworthy. Only that one is read: a proxy which writes,
  // say, only X-Real-IP passes a client-supplied X-Forwarded-For through
  // untouched, so a gateway that believed both would let the client choose
  // whichever header the proxy did not overwrite — and rotate it per request
  // to walk around the per-address lockout.
  const source = header === 'x-real-ip' ? 'x-real-ip' : 'x-forwarded-for'
  const raw = headerValue(req.headers?.[source])
  if (raw.trim() === '') return peer

  if (source === 'x-real-ip') {
    // Single value the proxy wrote; when it somehow repeats, the rightmost
    // segment is the nearest hop — ours.
    const segments = raw.split(',')
    return parseChainEntry(segments[segments.length - 1]) ?? peer
  }

  const entries = raw.split(',')
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = parseChainEntry(entries[i])
    // A malformed hop means the chain can no longer be reasoned about:
    // stop and keep the peer instead of trusting a half-parsed list.
    if (entry === null) return peer
    if (matcherFor(trustedProxies).test(entry)) continue
    return entry
  }
  // Every hop is a trusted proxy: the chain proves nothing about a client.
  return peer
}
