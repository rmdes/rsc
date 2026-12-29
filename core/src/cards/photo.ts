import { fetchBounded, readCappedBytes, raceDeadline, DeadlineError, type FetchCtx } from '../logical/acquisition.ts'
import type { LookupFn } from '../domain/push-guard.ts'
import { isReadable } from './draw.ts'

// The address comes from someone else's post or profile, so it goes through the same
// guarded fetch as feeds (private addresses refused on every redirect), https only.

const HEADERS = { 'user-agent': 'RSC/0.1 (+https://github.com/rmdes/rsc)', accept: 'image/webp, image/png, image/jpeg, image/gif' }
// ponytail: file size stands in for picture size, to skip icons and spacers. Read the
// real dimensions if good small pictures get dropped.
const CARD_MIN_BYTES = 5 * 1024

// `why` is for the person who typed the address. It does not tell a private address from
// a blocked source.
export type PhotoAnswer = { ok: Buffer } | { why: string }

const UNREACHABLE = 'that picture could not be reached'
const SLOW = 'that picture took too long to arrive'

interface PhotoDeps {
  fetchFn?: typeof fetch
  lookupFn?: LookupFn
  isTombstoned: (url: string) => boolean
  deadlineMs?: number
}

export function createPhotoFetcher(
  { fetchFn = fetch, lookupFn, isTombstoned, deadlineMs = 5000 }: PhotoDeps,
  { minBytes }: { minBytes: number },
): (url: string) => Promise<PhotoAnswer> {
  async function load(url: string, late: AbortSignal): Promise<PhotoAnswer> {
    // Aborted on every way out, so a refused or unread response does not keep its
    // connection open until the deadline.
    const done = new AbortController()
    const ctx: FetchCtx = {
      fetchFn, lookupFn, isTombstoned, signal: AbortSignal.any([done.signal, late]), headers: HEADERS, httpsOnly: true,
      // Not a feed: no aliases, no conditional request, no ownership (as in verification.ts).
      sourceId: 'card-photo', ownedAliases: new Set(), validators: null, aliasOwner: () => null,
    }
    try {
      const result = await fetchBounded(url, ctx)
      if (result.kind === 'failure' && result.diagnostic === 'blocked not https') return { why: 'the address of a picture must start with https://' }
      if (result.kind === 'failure' && result.diagnostic.startsWith('blocked ') && !result.diagnostic.endsWith('does not resolve')) return { why: 'that address cannot be used' }
      if (result.kind !== 'response') return { why: late.aborted ? SLOW : UNREACHABLE }
      if (!result.res.ok) return { why: `that address answered with error ${result.res.status}` }
      const bytes = await readCappedBytes(result.res)
      if (!bytes) return { why: 'that picture is too large: at most 5 MB' }
      if (bytes.length < minBytes) return { why: 'that picture is too small' }
      if (!(await isReadable(bytes))) return { why: 'that address does not give a picture RSC can read (JPEG, PNG, WebP or GIF, at most 16 megapixels)' }
      return { ok: bytes }
    } finally {
      done.abort()
    }
  }
  return (url) => {
    const late = AbortSignal.timeout(deadlineMs)
    // The signal stops the request; the race also covers a DNS lookup, which has no signal.
    return raceDeadline(load(url, late), deadlineMs)
      .catch((err) => ({ why: late.aborted || err instanceof DeadlineError ? SLOW : UNREACHABLE }))
  }
}

// For link preview cards: every failure is null, and the card is drawn without the photo.
export function createPhotoLoader(deps: PhotoDeps): (url: string) => Promise<Buffer | null> {
  const get = createPhotoFetcher(deps, { minBytes: CARD_MIN_BYTES })
  return async (url) => {
    const answer = await get(url)
    return 'ok' in answer ? answer.ok : null
  }
}
