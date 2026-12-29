import { fetchBounded, readCappedBytes, raceDeadline, type FetchCtx } from '../logical/acquisition.ts'
import type { LookupFn } from '../domain/push-guard.ts'
import { isReadable } from './draw.ts'

// The address comes from someone else's post, so it goes through the same guarded fetch
// as feeds (private addresses refused on every redirect), https only. Every failure is
// null: the card is then drawn without the photo.

const HEADERS = { 'user-agent': 'RSC/0.1 (+https://github.com/rmdes/rsc)', accept: 'image/webp, image/png, image/jpeg, image/gif' }
// ponytail: file size stands in for picture size, to skip icons and spacers. Read the
// real dimensions if good small pictures get dropped.
const MIN_BYTES = 5 * 1024

export function createPhotoLoader({ fetchFn = fetch, lookupFn, isTombstoned, deadlineMs = 5000 }: {
  fetchFn?: typeof fetch
  lookupFn?: LookupFn
  isTombstoned: (url: string) => boolean
  deadlineMs?: number
}): (url: string) => Promise<Buffer | null> {
  async function load(url: string): Promise<Buffer | null> {
    // Aborted on every way out, so a refused or unread response does not keep its
    // connection open until the deadline.
    const done = new AbortController()
    const ctx: FetchCtx = {
      fetchFn, lookupFn, isTombstoned, signal: AbortSignal.any([done.signal, AbortSignal.timeout(deadlineMs)]), headers: HEADERS, httpsOnly: true,
      // Not a feed: no aliases, no conditional request, no ownership (as in verification.ts).
      sourceId: 'card-photo', ownedAliases: new Set(), validators: null, aliasOwner: () => null,
    }
    try {
      const result = await fetchBounded(url, ctx)
      if (result.kind !== 'response' || !result.res.ok) return null
      const bytes = await readCappedBytes(result.res)
      return bytes && bytes.length >= MIN_BYTES && (await isReadable(bytes)) ? bytes : null
    } finally {
      done.abort()
    }
  }
  // The signal stops the request; the race also covers a DNS lookup, which has no signal.
  return (url) => raceDeadline(load(url), deadlineMs).catch(() => null)
}
