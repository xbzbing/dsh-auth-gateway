/**
 * Source-address resolution (lib/client-ip.js): the trusted-proxy rule list
 * (address / CIDR / loopback), the right-to-left `x-forwarded-for` walk, the
 * `x-real-ip` fallback and the anti-spoofing fallbacks.
 *
 * These are the semantics the audit-log `ip`, the lockout key and the OTP
 * window key all share, so a regression here is a security regression.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  canonIp, normalizeTrustedProxies, compileProxyRules, isTrustedProxy,
  resolveClientIp, MAX_TRUSTED_PROXIES,
} from '../lib/client-ip.js'

/** Request-shaped stub: a socket peer plus optional headers. */
const req = (remoteAddress, headers = {}) => ({ socket: { remoteAddress }, headers })

test('canonIp collapses spellings of the same address', () => {
  assert.equal(canonIp('127.0.0.1'), '127.0.0.1')
  // IPv4-mapped IPv6 is how Node spells an IPv4 peer on a dual-stack socket.
  assert.equal(canonIp('::ffff:127.0.0.1'), '127.0.0.1')
  assert.equal(canonIp('::ffff:7f00:1'), '127.0.0.1')
  assert.equal(canonIp('[::1]'), '::1')
  assert.equal(canonIp('2001:0DB8:0:0:0:0:0:1'), '2001:db8::1')
  assert.equal(canonIp('fe80::1%eth0'), 'fe80::1')
})

test('canonIp rejects non-addresses', () => {
  for (const bad of ['', '  ', 'localhost', 'not-an-ip', '1.2.3', '999.1.1.1', '1.2.3.4.5', 'evil, 1.2.3.4', null, 42, undefined]) {
    assert.equal(canonIp(bad), null, `${JSON.stringify(bad)} must not parse as an IP`)
  }
})

test('normalizeTrustedProxies accepts addresses, CIDR and loopback', () => {
  assert.deepEqual(normalizeTrustedProxies(undefined), [])
  assert.deepEqual(normalizeTrustedProxies(null), [])
  assert.deepEqual(normalizeTrustedProxies([]), [])
  assert.deepEqual(normalizeTrustedProxies(['127.0.0.1', '::1']), ['127.0.0.1', '::1'])
  assert.deepEqual(normalizeTrustedProxies('127.0.0.1, ::1'), ['127.0.0.1', '::1'])
  // A panel textarea is newline-separated; both separators parse.
  assert.deepEqual(normalizeTrustedProxies('127.0.0.1\n172.20.0.0/16'), ['127.0.0.1', '172.20.0.0/16'])
  // CIDR host bits are masked away, so 'the same network' written twice dedupes.
  assert.deepEqual(normalizeTrustedProxies(['172.20.5.7/16', '172.20.0.0/16']), ['172.20.0.0/16'])
  assert.deepEqual(normalizeTrustedProxies(['fd00::1/64']), ['fd00::/64'])
  assert.deepEqual(normalizeTrustedProxies(['loopback', 'LOOPBACK']), ['loopback'])
  // The mapped and plain spellings of one address are one entry.
  assert.deepEqual(normalizeTrustedProxies(['127.0.0.1', '::ffff:127.0.0.1']), ['127.0.0.1'])
})

test('normalizeTrustedProxies refuses anything that is not a valid rule', () => {
  assert.throws(() => normalizeTrustedProxies(['localhost']), /not a valid rule/)
  assert.throws(() => normalizeTrustedProxies(['10.0.0.0/33']), /not a valid rule/)
  assert.throws(() => normalizeTrustedProxies(['loopback/8']), /not a valid rule/)
  assert.throws(() => normalizeTrustedProxies(['172.20.0.0/16/8']), /not a valid rule/)
  assert.throws(() => normalizeTrustedProxies(['::ffff:172.20.0.0/120']), /IPv4 CIDR/)
  assert.throws(() => normalizeTrustedProxies(['']), /non-empty/)
  assert.throws(() => normalizeTrustedProxies(''), /non-empty/)
  assert.throws(() => normalizeTrustedProxies('127.0.0.1,'), /non-empty/)
  assert.throws(() => normalizeTrustedProxies(',127.0.0.1'), /non-empty/)
  assert.throws(() => normalizeTrustedProxies(42), /must be an array/)
  assert.throws(() => normalizeTrustedProxies(true), /must be an array/)
  // The list is echoed into the audit reason: bound it.
  const many = Array.from({ length: MAX_TRUSTED_PROXIES + 1 }, (_, i) => `10.0.0.${i}`)
  assert.throws(() => normalizeTrustedProxies(many), /at most/)
})

test('rules match by canonical form, including CIDR and loopback', () => {
  const rules = normalizeTrustedProxies(['127.0.0.1', '172.20.0.0/16', 'fd00::/64', 'loopback'])
  const trust = compileProxyRules(rules)
  assert.equal(trust.test('127.0.0.1'), true)
  assert.equal(trust.test('::ffff:127.0.0.1'), true, 'mapped spelling matches the IPv4 rule')
  assert.equal(trust.test('172.20.0.3'), true, 'inside the CIDR')
  assert.equal(trust.test('172.21.0.3'), false, 'next subnet is NOT trusted')
  assert.equal(trust.test('fd00::1'), true)
  assert.equal(trust.test('fd01::1'), false)
  assert.equal(trust.test('::1'), true, 'loopback shorthand covers ::1')
  assert.equal(trust.test('127.255.255.254'), true, 'loopback shorthand covers 127/8')
  assert.equal(trust.test('203.0.113.7'), false)
  assert.equal(trust.test('garbage'), false)
  // isTrustedProxy is the same matcher behind a string address.
  assert.equal(isTrustedProxy('172.20.0.3', rules), true)
  assert.equal(isTrustedProxy('203.0.113.7', rules), false)
  assert.equal(isTrustedProxy('172.20.0.3', []), false)
})

test('no trusted rules configured: no forwarding header is ever read', () => {
  // The default and the historical rule: a direct peer cannot talk its way
  // into a different source address (lockout evasion / audit poisoning).
  assert.equal(resolveClientIp(req('203.0.113.9', { 'x-forwarded-for': '10.0.0.1' })), '203.0.113.9')
  assert.equal(resolveClientIp(req('203.0.113.9', { 'x-forwarded-for': '10.0.0.1' }), []), '203.0.113.9')
  assert.equal(resolveClientIp(req('203.0.113.9', { 'x-real-ip': '10.0.0.1' }), []), '203.0.113.9')
})

test('untrusted peer: forwarded headers are ignored even when rules exist', () => {
  const rules = ['172.20.0.0/16']
  assert.equal(resolveClientIp(req('203.0.113.9', { 'x-forwarded-for': '10.0.0.1' }), rules), '203.0.113.9')
  assert.equal(resolveClientIp(req('203.0.113.9', { 'x-real-ip': '10.0.0.1' }), rules), '203.0.113.9')
})

test('trusted peer without forwarding headers falls back to the peer', () => {
  const rules = ['127.0.0.1']
  assert.equal(resolveClientIp(req('127.0.0.1'), rules), '127.0.0.1')
  assert.equal(resolveClientIp(req('::ffff:127.0.0.1'), rules), '::ffff:127.0.0.1')
  assert.equal(resolveClientIp(req('127.0.0.1', { 'x-forwarded-for': '   ' }), rules), '127.0.0.1')
})

test('trusted peer: the rightmost untrusted hop is the client', () => {
  const rules = ['127.0.0.1']
  // nginx `$proxy_add_x_forwarded_for` appends the real peer AFTER whatever
  // the client sent, so a forged prefix can never win.
  assert.equal(resolveClientIp(req('127.0.0.1', { 'x-forwarded-for': '6.6.6.6, 203.0.113.7' }), rules), '203.0.113.7')
  assert.equal(resolveClientIp(req('127.0.0.1', { 'x-forwarded-for': '203.0.113.7' }), rules), '203.0.113.7')
  // Header may arrive as a list of values (duplicate headers).
  assert.equal(resolveClientIp(req('127.0.0.1', { 'x-forwarded-for': ['6.6.6.6', '203.0.113.7'] }), rules), '203.0.113.7')
})

test('every hop between client and gateway must be listed', () => {
  // C -> P1 (listed) -> P2 (listed, our peer): the walk skips both.
  const both = ['172.20.0.0/16', '10.0.0.0/8']
  assert.equal(resolveClientIp(req('172.20.0.3', { 'x-forwarded-for': '203.0.113.7, 10.0.0.1' }), both), '203.0.113.7')
  // P1 NOT listed: it is the rightmost untrusted hop, so it — not the real
  // client — is what the gateway can prove. Deliberate: an unlisted hop
  // terminates the walk instead of guessing through it.
  assert.equal(resolveClientIp(req('172.20.0.3', { 'x-forwarded-for': '203.0.113.7, 10.0.0.1' }), ['172.20.0.0/16']), '10.0.0.1')
})

test('a malformed hop stops the walk and keeps the peer', () => {
  const rules = ['127.0.0.1']
  assert.equal(resolveClientIp(req('127.0.0.1', { 'x-forwarded-for': '203.0.113.7, garbage' }), rules), '127.0.0.1')
  assert.equal(resolveClientIp(req('127.0.0.1', { 'x-forwarded-for': '203.0.113.7, ' }), rules), '127.0.0.1')
  // A chain of only trusted hops proves nothing about a client.
  assert.equal(resolveClientIp(req('127.0.0.1', { 'x-forwarded-for': '10.0.0.1' }), ['127.0.0.1', '10.0.0.1']), '127.0.0.1')
})

test('x-real-ip is the fallback when no chain is present', () => {
  const rules = ['172.20.0.0/16']
  // Single-value header written by the proxy (nginx proxy_set_header X-Real-IP).
  assert.equal(resolveClientIp(req('172.20.0.3', { 'x-real-ip': '203.0.113.7' }), rules), '203.0.113.7')
  // A chain always wins: it carries hop information the single value does not.
  assert.equal(
    resolveClientIp(req('172.20.0.3', { 'x-forwarded-for': '203.0.113.7', 'x-real-ip': '9.9.9.9' }), rules),
    '203.0.113.7',
  )
  // Garbage in the single header falls back to the peer, never a bad parse.
  assert.equal(resolveClientIp(req('172.20.0.3', { 'x-real-ip': 'not-an-ip' }), rules), '172.20.0.3')
  // Still only behind a trusted peer.
  assert.equal(resolveClientIp(req('203.0.113.9', { 'x-real-ip': '9.9.9.9' }), rules), '203.0.113.9')
})

test('proxy-style chain entries (port / brackets) parse', () => {
  const rules = ['127.0.0.1']
  assert.equal(resolveClientIp(req('127.0.0.1', { 'x-forwarded-for': '203.0.113.7:4711' }), rules), '203.0.113.7')
  assert.equal(resolveClientIp(req('127.0.0.1', { 'x-forwarded-for': '[2001:db8::1]:443' }), rules), '2001:db8::1')
})

test('a socket without an address reports unknown', () => {
  assert.equal(resolveClientIp({ headers: {} }, ['127.0.0.1']), 'unknown')
  assert.equal(resolveClientIp({ socket: {}, headers: { 'x-forwarded-for': '1.2.3.4' } }, ['127.0.0.1']), 'unknown')
})
