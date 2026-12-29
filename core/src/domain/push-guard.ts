import { lookup } from 'node:dns/promises'
import { BlockList, isIP } from 'node:net'

export type LookupFn = (hostname: string) => Promise<Array<{ address: string }>>

// Addresses no feed, callback or photo may be fetched from: this machine, private and
// carrier networks (100.64/10 is also Tailscale), multicast, reserved, and the IPv6 forms
// that wrap an IPv4 address. The documentation ranges are left out: nothing answers there,
// and tests use them as public addresses.
const blocked = new BlockList()
for (const [net, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) blocked.addSubnet(net, prefix, 'ipv4')
for (const [net, prefix] of [
  ['::', 96], ['64:ff9b:1::', 48], ['2001::', 32], ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8],
] as const) blocked.addSubnet(net, prefix, 'ipv6')

// False for anything that is not an IP address, host names included.
export function isPrivateIp(ip: string): boolean {
  const address = ip.toLowerCase().replace(/%.*$/, '') // drop an interface name
  const family = isIP(address)
  if (family === 0) return false
  if (family === 4) return blocked.check(address, 'ipv4')
  // An IPv6-only host reaches public IPv4 sites through 64:ff9b::/96: judge what it wraps.
  // BlockList applies the IPv4 rules to ::ffff: addresses in both spellings.
  const v6 = new URL(`http://[${address}]`).hostname.slice(1, -1) // one spelling per address
  return blocked.check(v6.startsWith('64:ff9b::') ? `::ffff:${v6.slice(9) || '0:0'}` : v6, 'ipv6')
}

// What a person is told whenever no answer came that RSC may use: refused, unknown, blocked,
// broken or too slow. One sentence, so it does not tell which names exist on our own network.
export const NO_ANSWER = 'RSC could not get anything from that address. Check it, or try again later.'

const defaultLookup: LookupFn = (h) => lookup(h, { all: true })

// Fetch-time hop guard (spec §1.5): the SSRF gate PLUS a credential check.
// The logical-v2 acquisition fetcher applies this to the initial URL and to
// EVERY redirect target — V1's establishFederation never fetches, so a stored
// remote_sources_v2 row may carry an RFC1918 or credential-bearing URL that no
// owner path could have produced. Layered on checkCallbackUrl so the SSRF logic
// stays single-sourced; the LookupFn seam keeps it testable with no real DNS.
export async function checkFetchHop(raw: string, lookupFn: LookupFn = defaultLookup): Promise<{ ok: true; host: string } | { ok: false; reason: string }> {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return { ok: false, reason: 'target is not a URL' }
  }
  if (url.username || url.password) return { ok: false, reason: 'target carries credentials' }
  return checkCallbackUrl(raw, lookupFn)
}

// SSRF gate for subscriber callbacks (spec H2 rule 2). Resolution happens at
// registration only; the rebinding residual is an accepted, ledgered decision.
export async function checkCallbackUrl(raw: string, lookupFn: LookupFn = defaultLookup): Promise<{ ok: true; host: string } | { ok: false; reason: string }> {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return { ok: false, reason: 'callback is not a URL' }
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { ok: false, reason: 'callback must be http(s)' }
  const host = url.hostname.replace(/^\[|\]$/g, '') // strip IPv6 brackets
  if (host === 'localhost' || host.endsWith('.localhost')) return { ok: false, reason: 'callback host is local' }
  if (isIP(host)) {
    if (isPrivateIp(host)) return { ok: false, reason: 'callback host is private' }
    return { ok: true, host }
  }
  try {
    const addrs = await lookupFn(host)
    // Resolve ALL records; any-private-rejects closes the multi-record bypass (rebinding remains accepted/ledgered).
    if (addrs.length === 0) return { ok: false, reason: 'callback host does not resolve' }
    if (addrs.some((a) => isPrivateIp(a.address))) return { ok: false, reason: 'callback host resolves to a private address' }
  } catch {
    return { ok: false, reason: 'callback host does not resolve' }
  }
  return { ok: true, host }
}
