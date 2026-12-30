import { FEED_FETCH_HEADERS, fetchBounded, raceDeadline, readBody, DeadlineError, type FetchCtx } from '../logical/acquisition.ts'
import { fixedWindow } from '../fixed-window.ts'
import { parseFeedWithMeta, type ParsedItem } from './ingest.ts'
import type { LookupFn } from './push-guard.ts'
import { reasonFor, reasonForFailure, type FetchReason } from './fetch-reason.ts'
import { readPage } from './read-page.ts'
import type { Discovered } from './discovery.ts'

// Reads an address before anybody subscribes to it: the feed itself, or the feeds a page has.
// Stores nothing.

export interface FeedChoice {
  url: string // what to subscribe to
  landedOn: string // after redirects
  hops: string[] // every address it was sent on to
  format: 'rss' | 'atom' | 'json' | 'hfeed' | null // null: could not be read
  title: string | null
  posts: number
  newestAt: string | null
  comments: boolean
  samePosts: boolean // as a feed above it
  picked: boolean
  reason: FetchReason | null
  status: number | null
}
export type FeedCheck =
  | { kind: 'feed'; choice: FeedChoice }
  | { kind: 'choices'; choices: FeedChoice[]; more: boolean }
  | { kind: 'failed'; reason: FetchReason; status: number | null }

const MAX_CHOICES = 8
const AT_A_TIME = 3
const GUESSES = ['/feed/', '/feed.xml', '/rss.xml', '/atom.xml', '/index.xml']

const COMMENT_ADDRESS = /\/comments\/feed\b|\/feed\/comments\b|\/comments\/?$|comments\.(?:xml|rss|atom)$/i
const COMMENT_NAME = /\bcomments? feed\b|^\s*comments (?:for|on)\b/i

// WordPress names its feed of comments beside the feed of posts, and some sites name only that.
// Its entries link to #comment-… in every language.
export function isCommentFeed(feed: { url: string; names: (string | null)[]; items: Pick<ParsedItem, 'url'>[] }): boolean {
  const toComments = feed.items.filter((i) => i.url?.includes('#comment-')).length
  return (toComments > 0 && toComments * 2 >= feed.items.length)
    || COMMENT_ADDRESS.test(URL.parse(feed.url)?.pathname ?? '')
    || feed.names.some((n) => n !== null && COMMENT_NAME.test(n))
}

type Failed = { reason: FetchReason; status: number | null }
type Loaded = { body: string | null; cut: boolean; res: Response; landedOn: string; hops: string[] }
type Read = Failed | { choice: FeedChoice; links: Set<string> }

export type FeedChecker = (url: string) => Promise<FeedCheck>

export function createFeedChecker({ fetchFn = fetch, lookupFn, isRefused, deadlineMs = 20_000, pageMs = 10_000 }: {
  fetchFn?: typeof fetch
  lookupFn?: LookupFn
  isRefused: (url: string) => boolean // removed, blocked or not subscribable: never fetched
  deadlineMs?: number
  pageMs?: number
}): FeedChecker {
  async function load(url: string, signal: AbortSignal): Promise<Failed | Loaded> {
    const ctx: FetchCtx = {
      fetchFn, lookupFn, signal, isTombstoned: isRefused, headers: FEED_FETCH_HEADERS,
      sourceId: 'check', ownedAliases: new Set(), validators: null, aliasOwner: () => null,
    }
    try {
      const r = await fetchBounded(url, ctx)
      if (r.kind === 'failure') return { reason: signal.aborted ? 'timeout' : reasonForFailure(r.diagnostic), status: null }
      if (r.kind === 'loop') return { reason: 'redirects', status: null }
      if (r.kind !== 'response') return { reason: 'no_answer', status: null } // a 304 nobody asked for
      return { ...(await readBody(r.res)), res: r.res, landedOn: r.effectiveUrl, hops: r.redirects.map((h) => h.toEvidence) }
    } catch {
      return { reason: signal.aborted ? 'timeout' : 'no_answer', status: null }
    }
  }

  const failed = (reason: FetchReason, res: Response): Failed => ({ reason, status: res.status >= 400 ? res.status : null })

  async function asFeed(url: string, page: Loaded, label: string | null): Promise<Read> {
    if (page.body === null) return failed(reasonFor(page.res, '') ?? 'too_large', page.res)
    const started = new Date().toISOString()
    let feed: Awaited<ReturnType<typeof parseFeedWithMeta>>
    try {
      feed = await parseFeedWithMeta(page.body)
    } catch {
      return failed(reasonFor(page.res, page.body) ?? 'not_a_feed', page.res)
    }
    // A cut feed that lists its oldest posts first: the news is in the part that was not read.
    if (page.cut && (feed.items.length === 0 || feed.items[0].publishedAt < feed.items.at(-1)!.publishedAt)) return failed('too_large', page.res)
    // The parser gives posts without a date the present time.
    const dates = feed.items.map((i) => i.publishedAt).filter((d) => d < started).sort()
    return {
      links: new Set(feed.items.flatMap((i) => i.url ?? [])),
      choice: {
        url, landedOn: page.landedOn, hops: page.hops, format: feed.format, title: feed.title?.trim() || label, posts: feed.items.length, newestAt: dates.at(-1) ?? null,
        comments: isCommentFeed({ url: page.landedOn, names: [label, feed.title], items: feed.items }), samePosts: false, picked: false, reason: null, status: null,
      },
    }
  }

  const blank = (url: string, title: string | null): FeedChoice =>
    ({ url, landedOn: url, hops: [], format: null, title, posts: 0, newestAt: null, comments: false, samePosts: false, picked: false, reason: null, status: null })

  return async (url) => {
    const done = new AbortController()
    const end = Date.now() + deadlineMs
    // The signal stops a request; the race also covers a name lookup, which has none.
    const inTime = (address: string): Promise<Failed | Loaded> => {
      const ms = Math.max(0, Math.min(pageMs, end - Date.now()))
      return raceDeadline(load(address, AbortSignal.any([done.signal, AbortSignal.timeout(ms)])), ms).catch((): Failed => ({ reason: 'timeout', status: null }))
    }
    try {
      const page = await inTime(url)
      if ('reason' in page) return { kind: 'failed', ...page }
      const self = await asFeed(url, page, null)
      if ('choice' in self) return self.choice.comments ? { kind: 'choices', choices: [self.choice], more: false } : { kind: 'feed', choice: self.choice }
      if (self.reason !== 'not_a_feed' || page.body === null) return { kind: 'failed', ...self }

      const started = new Date().toISOString()
      const read: Discovered = await raceDeadline(readPage(page.body, page.landedOn).catch(() => ({ feedUrl: null, feeds: [], hentries: [] })), Math.max(0, end - Date.now()))
      const named = read.feeds.filter((f) => f.url !== page.landedOn && f.url !== url)
      const guessing = named.length === 0
      const wanted = guessing ? GUESSES.map((p) => ({ url: new URL(p, page.landedOn).href, title: null })) : named.slice(0, MAX_CHOICES)

      const found: { choice: FeedChoice; links: Set<string> }[] = new Array(wanted.length)
      let next = 0
      const worker = async (): Promise<void> => {
        for (let i = next++; i < wanted.length; i = next++) {
          const w = wanted[i]
          const got = await inTime(w.url)
          const r = 'reason' in got ? got : await asFeed(w.url, got, w.title)
          found[i] = 'choice' in r ? r : { choice: { ...blank(w.url, w.title), ...r }, links: new Set() }
        }
      }
      await Promise.all(Array.from({ length: AT_A_TIME }, worker))

      const list: typeof found = []
      for (const f of found) {
        if (guessing && f.choice.reason) continue // a guess that is not there is no news
        if (list.some((l) => l.choice.landedOn === f.choice.landedOn)) continue
        list.push(f)
      }
      if (read.hentries.length > 0) {
        const dates = read.hentries.map((h) => h.publishedAt).filter((d) => d < started).sort()
        list.push({
          links: new Set(read.hentries.flatMap((h) => h.url ?? [])),
          choice: { ...blank(url, null), landedOn: page.landedOn, hops: page.hops, format: 'hfeed', posts: read.hentries.length, newestAt: dates.at(-1) ?? null },
        })
      }
      if (list.length === 0) return { kind: 'failed', reason: 'not_a_feed', status: null }

      const posts = list.filter((l) => !l.choice.reason && !l.choice.comments)
      posts.forEach((l, i) => {
        l.choice.samePosts = l.links.size > 0 && posts.slice(0, i).some((above) => [...l.links].filter((x) => above.links.has(x)).length * 2 >= l.links.size)
      })
      const pick = posts.find((l) => l.choice.format !== 'hfeed') ?? posts.find((l) => l.choice.posts > 1)
      if (pick) pick.choice.picked = true
      return { kind: 'choices', choices: list.map((l) => l.choice), more: named.length > MAX_CHOICES }
    } catch (err) {
      return { kind: 'failed', reason: err instanceof DeadlineError ? 'timeout' : 'no_answer', status: null }
    } finally {
      done.abort()
    }
  }
}

// A check makes up to 54 requests to servers a member chose. Slots are never given back.
const HOUR_MS = 60 * 60_000
export type CheckGate = <T>(userId: string, work: () => Promise<T>) => Promise<T | { kind: 'limited'; error: string }>
export function createCheckGate(clock?: () => number): CheckGate {
  const mine = fixedWindow(HOUR_MS, 30, clock)
  const everyone = fixedWindow(HOUR_MS, 200, clock)
  const busy = new Set<string>()
  return async (userId, work) => {
    if (busy.has(userId)) return { kind: 'limited', error: 'RSC is still reading the last address; try again in a moment' }
    if (!mine.take(userId) || !everyone.take()) return { kind: 'limited', error: 'too many addresses checked; try again in an hour' }
    busy.add(userId)
    try {
      return await work()
    } finally {
      busy.delete(userId)
    }
  }
}
