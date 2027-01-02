import { USER_AGENT } from './user-agent.ts'
import { fetchBounded, readCappedBytes, raceDeadline } from '../logical/acquisition.ts'
import { NO_ANSWER, type LookupFn } from './push-guard.ts'
import { MAX_CHARS } from './read-page.ts'

// A web page at an address someone typed, through the same guarded fetch as feeds and
// photos (cards/photo.ts): private addresses are refused on every redirect.

// An address as people type it: "ann.example" means https. Null: not usable at all.
export function typedAddress(v: unknown): string | null {
  const s = typeof v === 'string' ? v.trim() : ''
  if (!s || s.length > 2048) return null
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `https://${s}`
}

export const FETCH_HEADERS = { 'user-agent': USER_AGENT, accept: 'text/html, application/xhtml+xml;q=0.9' }

// Not a feed: no aliases, no conditional request, no ownership (as in verification.ts).
export const NOT_A_FEED = { ownedAliases: new Set<string>(), validators: null, aliasOwner: () => null }

// The signal is aborted on every way out, so an unread response does not keep its connection
// open. The race also covers a DNS lookup, which has no signal.
export async function withDeadline<T>(ms: number, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const done = new AbortController()
  try {
    return await raceDeadline(work(done.signal), ms)
  } finally {
    done.abort()
  }
}

// `why` is for the person who typed the address.
// Never show them the kind: it tells a private name from one that does not exist.
export type PageAnswer =
  | { kind: 'page'; html: string; url: string }
  | { kind: 'gone' }
  | { kind: 'refused'; why: string }
  | { kind: 'unreachable'; why: string }

interface Want { accept: string; type: RegExp; maxChars: number; not: string; beginning?: true }
const HTML: Want = { accept: FETCH_HEADERS.accept, type: /^(text\/html|application\/xhtml\+xml)\s*(;|$)/i, maxChars: MAX_CHARS, not: 'that address is not a web page' }
// For what a page says of itself, which stands at its beginning: the rest of a long one is left out.
export const HTML_BEGINNING: Want = { ...HTML, beginning: true }
export const JSON_ANSWER: Want = { accept: 'application/json', type: /^(application|text)\/([a-z0-9.+-]*\+)?(json|javascript)(\+oembed)?\s*(;|$)/i, maxChars: 100_000, not: 'that address does not give JSON' }
// The comments feed of a post on another RSC (conversations/worker.ts).
export const FEED_ANSWER: Want = { accept: 'application/rss+xml', type: /^(application|text)\/([a-z0-9.+-]*\+)?xml\s*(;|$)/i, maxChars: 5_000_000, not: 'that address is not a feed' }
// The page of an app (apps/client.ts), which may also be JSON.
export const APP_PAGE: Want = { ...HTML, accept: 'application/json, text/html;q=0.9', type: /^(text\/html|application\/xhtml\+xml|application\/([a-z0-9.+-]*\+)?json)\s*(;|$)/i, beginning: true }

// As browsers choose the encoding: a mark at the beginning, the answer, then a <meta> of the
// page. Many Japanese pages are not in UTF-8.
function decoded(bytes: Buffer, type: string): string {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return bytes.toString('utf8', 3)
  const inPage = /^text\/html/i.test(type) ? /<meta\s+(?:charset|[^<>]{0,100}?content-type[^<>]{0,100}?charset)\s*=\s*["']?\s*([\w-]+)/i.exec(bytes.toString('latin1', 0, 4096))?.[1] : undefined
  // A page whose <meta> could be read is not in UTF-16, whatever it says.
  const label = /charset\s*=\s*["']?([\w-]+)/i.exec(type)?.[1] ?? (inPage && !/^utf-?16/i.test(inPage) ? inPage : 'utf-8')
  try {
    return new TextDecoder(label).decode(bytes)
  } catch { // no such encoding
    return bytes.toString('utf8')
  }
}

const UNREACHABLE: PageAnswer = { kind: 'unreachable', why: NO_ANSWER }

export function createPageFetcher({ fetchFn = fetch, lookupFn, isTombstoned, deadlineMs = 10_000 }: {
  fetchFn?: typeof fetch
  lookupFn?: LookupFn
  isTombstoned: (url: string) => boolean
  deadlineMs?: number
}, want: Want = HTML): (url: string) => Promise<PageAnswer> {
  async function load(url: string, signal: AbortSignal): Promise<PageAnswer> {
    const result = await fetchBounded(url, { ...NOT_A_FEED, fetchFn, lookupFn, isTombstoned, signal, headers: { ...FETCH_HEADERS, accept: want.accept }, sourceId: 'web-page' })
    if (result.kind === 'failure' && result.diagnostic.startsWith('blocked ') && !result.diagnostic.endsWith('does not resolve')) {
      return { kind: 'refused', why: NO_ANSWER }
    }
    if (result.kind !== 'response') return UNREACHABLE
    const { res, effectiveUrl } = result
    if (res.status === 404 || res.status === 410) return { kind: 'gone' }
    if (!res.ok) return { kind: 'unreachable', why: `that page answered with error ${res.status}` }
    if (!want.type.test(res.headers.get('content-type') ?? '')) return { kind: 'refused', why: want.not }
    const bytes = await readCappedBytes(res)
    const body = bytes && decoded(bytes, res.headers.get('content-type') ?? '')
    if (body === null || (body.length > want.maxChars && !want.beginning)) return { kind: 'refused', why: 'that page is too large' }
    return { kind: 'page', html: body.slice(0, want.maxChars), url: effectiveUrl }
  }
  return (url) => withDeadline(deadlineMs, (signal) => load(url, signal)).catch(() => UNREACHABLE)
}
