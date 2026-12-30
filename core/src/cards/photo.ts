import { USER_AGENT } from '../domain/user-agent.ts'
import { fetchBounded, readCappedBytes, raceDeadline, type FetchCtx } from '../logical/acquisition.ts'
import { NO_ANSWER, type LookupFn } from '../domain/push-guard.ts'
import { MAX_ACTIVE } from './cards.ts'
import { isReadable } from './draw.ts'

// The address comes from someone else's post or profile, so it goes through the same
// guarded fetch as feeds (private addresses refused on every redirect), https only.

const HEADERS = { 'user-agent': USER_AGENT, accept: 'image/webp, image/png, image/jpeg, image/gif' }
// ponytail: file size stands in for picture size, to skip icons and spacers. Read the
// real dimensions if good small pictures get dropped.
const CARD_MIN_BYTES = 5 * 1024

const BUSY = 'RSC is busy with other pictures. Try again in a moment.'

// `why` is for the person who typed the address.
export type PhotoAnswer = { ok: Buffer } | { why: string }

interface PhotoDeps {
  fetchFn?: typeof fetch
  lookupFn?: LookupFn
  isTombstoned: (url: string) => boolean
  deadlineMs?: number
}

// maxOpen: how many pictures may be in memory at once, for everyone together.
export function createPhotoFetcher(
  { fetchFn = fetch, lookupFn, isTombstoned, deadlineMs = 5000 }: PhotoDeps,
  { minBytes, maxOpen }: { minBytes: number; maxOpen: number },
): (url: string) => Promise<PhotoAnswer> {
  async function load(url: string): Promise<PhotoAnswer> {
    // Aborted on every way out, so a refused or unread response does not keep its
    // connection open until the deadline.
    const done = new AbortController()
    const ctx: FetchCtx = {
      fetchFn, lookupFn, isTombstoned, signal: AbortSignal.any([done.signal, AbortSignal.timeout(deadlineMs)]), headers: HEADERS, httpsOnly: true,
      // Not a feed: no aliases, no conditional request, no ownership (as in verification.ts).
      sourceId: 'card-photo', ownedAliases: new Set(), validators: null, aliasOwner: () => null,
    }
    try {
      // Nothing stops a DNS lookup, but it holds no picture: past the deadline it must not
      // keep a place, or a few slow names would shut everyone else out.
      const result = await raceDeadline(fetchBounded(url, ctx), deadlineMs)
      if (result.kind === 'failure' && result.diagnostic === 'blocked not https') return { why: 'the address of a picture must start with https://' }
      if (result.kind !== 'response') return { why: NO_ANSWER }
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
  let open = 0
  return async (url) => {
    if (open >= maxOpen) return { why: BUSY }
    open++
    // The place comes back when the work ends, not at the deadline: nothing stops a
    // picture that waits for its turn to be decoded, and it stays in memory until then.
    const work = load(url).finally(() => { open-- })
    // The answer does not wait for that turn.
    return raceDeadline(work, deadlineMs).catch(() => ({ why: NO_ANSWER }))
  }
}

// For link preview cards: every failure is null, and the card is drawn without the photo.
export function createPhotoLoader(deps: PhotoDeps): (url: string) => Promise<Buffer | null> {
  const get = createPhotoFetcher(deps, { minBytes: CARD_MIN_BYTES, maxOpen: MAX_ACTIVE })
  return async (url) => {
    const answer = await get(url)
    return 'ok' in answer ? answer.ok : null
  }
}
