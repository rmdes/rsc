import { USER_AGENT } from './user-agent.ts'
import { fetchBounded, readCappedBody, raceDeadline, type FetchCtx } from '../logical/acquisition.ts'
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

// `why` is for the person who typed the address.
// Never show them the kind: it tells a private name from one that does not exist.
export type PageAnswer =
  | { kind: 'page'; html: string; url: string }
  | { kind: 'gone' }
  | { kind: 'refused'; why: string }
  | { kind: 'unreachable'; why: string }

interface Want { accept: string; type: RegExp; maxChars: number; not: string }
const HTML: Want = { accept: FETCH_HEADERS.accept, type: /^(text\/html|application\/xhtml\+xml)\s*(;|$)/i, maxChars: MAX_CHARS, not: 'that address is not a web page' }
export const JSON_ANSWER: Want = { accept: 'application/json', type: /^(application|text)\/([a-z0-9.+-]*\+)?(json|javascript)(\+oembed)?\s*(;|$)/i, maxChars: 100_000, not: 'that address does not give JSON' }

const UNREACHABLE: PageAnswer = { kind: 'unreachable', why: NO_ANSWER }

export function createPageFetcher({ fetchFn = fetch, lookupFn, isTombstoned, deadlineMs = 10_000 }: {
  fetchFn?: typeof fetch
  lookupFn?: LookupFn
  isTombstoned: (url: string) => boolean
  deadlineMs?: number
}, want: Want = HTML): (url: string) => Promise<PageAnswer> {
  async function load(url: string): Promise<PageAnswer> {
    // Aborted on every way out, so an unread response does not keep its connection open.
    const done = new AbortController()
    const ctx: FetchCtx = {
      fetchFn, lookupFn, isTombstoned, signal: AbortSignal.any([done.signal, AbortSignal.timeout(deadlineMs)]), headers: { ...FETCH_HEADERS, accept: want.accept },
      // Not a feed: no aliases, no conditional request, no ownership (as in verification.ts).
      sourceId: 'web-page', ownedAliases: new Set(), validators: null, aliasOwner: () => null,
    }
    try {
      const result = await fetchBounded(url, ctx)
      if (result.kind === 'failure' && result.diagnostic.startsWith('blocked ') && !result.diagnostic.endsWith('does not resolve')) {
        return { kind: 'refused', why: NO_ANSWER }
      }
      if (result.kind !== 'response') return UNREACHABLE
      const { res, effectiveUrl } = result
      if (res.status === 404 || res.status === 410) return { kind: 'gone' }
      if (!res.ok) return { kind: 'unreachable', why: `that page answered with error ${res.status}` }
      if (!want.type.test(res.headers.get('content-type') ?? '')) return { kind: 'refused', why: want.not }
      const { body } = await readCappedBody(res)
      if (body === null || body.length > want.maxChars) return { kind: 'refused', why: 'that page is too large' }
      return { kind: 'page', html: body, url: effectiveUrl }
    } finally {
      done.abort()
    }
  }
  // The signal stops the request; the race also covers a DNS lookup, which has no signal.
  return (url) => raceDeadline(load(url), deadlineMs).catch(() => UNREACHABLE)
}
