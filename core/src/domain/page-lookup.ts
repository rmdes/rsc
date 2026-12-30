// An address a member wants to answer: a post RSC has, a page it could read, or neither
// (spec 2026-12-30-reply-to-any-page §1-3).
import { squarePicture } from '../cards/draw.ts'
import type { PhotoAnswer } from '../cards/photo.ts'
import { fixedWindow } from '../fixed-window.ts'
import { raceDeadline } from '../logical/acquisition.ts'
import type { PageCardDto } from '../logical/types.ts'
import type { SqlitePageCards } from '../storage/page-cards-sqlite.ts'
import { siteOf, webUrl } from '../webmentions/rules.ts'
import { typedAddress, type PageAnswer } from './fetch-page.ts'
import type { PageRead } from './page-card.ts'
import { short } from './profile.ts'
import type { readPageCard } from './read-page.ts'
import { samePage } from './same-page.ts'

const HOUR_MS = 3_600_000
const LIMIT_MS = 20_000
const MAX_OPEN = 3
const BUSY = 'RSC is still reading other pages. Try again in a moment.'
const TOO_MANY = 'You have looked up many pages. Try again in an hour, or publish with the address alone.'
const NOT_READ = 'That page could not be read.'

export type Found =
  | { kind: 'post'; id: string }
  | { kind: 'card'; card: PageCardDto }
  | { kind: 'bare'; url: string; why: string }
  | { kind: 'refused'; why: string }

export interface LookupDeps {
  publicUrl: string | null
  cards: SqlitePageCards
  visibleItem: (id: string) => boolean
  itemsAt: (page: string) => string[]
  // Each of these must come to an end by itself: until then a lookup keeps its place.
  fetchPage: (url: string) => Promise<PageAnswer>
  fetchJson: (url: string) => Promise<PageAnswer>
  fetchPicture: (url: string) => Promise<PhotoAnswer>
  readCard: typeof readPageCard
  limitMs?: number
}

// One piece of work; null if it fails, or is not done or not begun in time.
type Step = <T>(work: () => Promise<T>) => Promise<T | null>

const sentence = (why: string): string => `${why[0].toUpperCase()}${why.slice(1).replace(/\.$/, '')}.`

// An address on the web that a member may answer; a name without a dot is of a local network.
export function pageAddress(v: unknown): URL | null {
  const u = webUrl(v)
  return u && /[^.]\.[^.]/.test(u.hostname) ? u : null
}

// What a page's oEmbed address says of it, as plain text. Its `html` is never used.
// Throws on what is no JSON.
export async function askOembed(fetchJson: (url: string) => Promise<PageAnswer>, address: string): Promise<{ author: { name: string; url: string | null } | null; title: string | null; picture: string | null }> {
  const answer = await fetchJson(address)
  const said = answer.kind === 'page' ? JSON.parse(answer.html) as Record<string, unknown> | null : null
  const text = (key: string, max: number): string | null => { const v = said?.[key]; return typeof v === 'string' ? short(v, max) : null }
  const name = text('author_name', 100)
  return {
    author: name ? { name, url: webUrl(said?.author_url)?.href ?? null } : null,
    title: text('title', 200),
    // YouTube's hqdefault has black bars above and below, mqdefault has none.
    picture: webUrl(said?.thumbnail_url)?.href.replace(/^(https:\/\/i\.ytimg\.com\/vi\/[^/]+\/)hqdefault\.jpg$/, '$1mqdefault.jpg') ?? null,
  }
}

// YouTube gives a server a page without a word about the video; it answers here instead.
export function knownOembed(address: string): string | null {
  const { hostname, pathname, searchParams } = new URL(address)
  const host = hostname.replace(/^(?:www|m|music)\./, '')
  const video = host === 'youtu.be' ? pathname.length > 1 : host === 'youtube.com' && (/^\/(?:shorts|live)\/./.test(pathname) || (pathname === '/watch' && searchParams.has('v')))
  return video ? `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(address)}` : null
}

export function createPageLookup({ publicUrl, cards, visibleItem, itemsAt, fetchPage, fetchJson, fetchPicture, readCard, limitMs = LIMIT_MS }: LookupDeps) {
  const members = fixedWindow(HOUR_MS, 30), waiting = fixedWindow(HOUR_MS, 5), all = fixedWindow(HOUR_MS, 200)
  const busy = new Set<string>()

  // What needs no request. Null: some other page. A post that may not be seen is never named.
  function known(address: string): Found | null {
    if (publicUrl !== null && siteOf(address) === siteOf(publicUrl)) {
      const id = /^\/post\/([^/]+)\/?$/.exec(new URL(address).pathname)?.[1]
      return id && visibleItem(id) ? { kind: 'post', id } : { kind: 'refused', why: 'That is a page of this site. You can reply to its posts.' }
    }
    const id = itemsAt(address).find(visibleItem)
    return id === undefined ? null : { kind: 'post', id }
  }

  async function read(userId: string, asked: string, step: Step): Promise<Found> {
    const video = knownOembed(asked)
    const told = video && await step(() => askOembed(fetchJson, video))
    if (told && told.title) {
      const got = told.picture ? await step(() => fetchPicture(told.picture!)) : null
      const picture = got && 'ok' in got ? await step(() => squarePicture(got.ok)) : null
      return { kind: 'card', card: cards.add(userId, { asked, url: asked, title: told.title, summary: null, author: told.author, authorPhoto: null, picture }, new Date().toISOString()) }
    }
    const answer = await step(() => fetchPage(asked))
    if (!answer) return { kind: 'bare', url: asked, why: 'That page took too long to answer.' }
    if (answer.kind === 'gone') return { kind: 'bare', url: asked, why: 'There is no page at that address.' }
    if (answer.kind !== 'page') return { kind: 'bare', url: asked, why: sentence(answer.why) }
    const url = webUrl(answer.url)?.href
    if (!url) return { kind: 'bare', url: asked, why: NOT_READ }
    const there = known(url)
    if (there) return there
    const page = await step(() => readCard(answer.html, url))
    if (!page) return { kind: 'bare', url, why: NOT_READ }

    const { author, title, picture } = await more(page, url, step)
    // ponytail: a picture left out because the fetcher was busy stays out for the day a card
    // is kept. Read such a page again if members notice.
    const image = async (from: string | null | undefined): Promise<Buffer | null> => {
      const got = from ? await step(() => fetchPicture(from)) : null
      return got && 'ok' in got ? step(() => squarePicture(got.ok)) : null
    }
    const authorPhoto = await image(author?.photo)
    return { kind: 'card', card: cards.add(userId, {
      asked, url, title, summary: page.summary, author, authorPhoto, picture: await image(picture),
    }, new Date().toISOString()) }
  }

  // At most one request more: the author's page on the same site, or oEmbed.
  async function more({ author, title, picture, oembed }: PageRead, url: string, step: Step): Promise<Pick<PageRead, 'author' | 'title' | 'picture'>> {
    const home = author?.url
    if (author && home && (!author.name || !author.photo) && siteOf(home) === siteOf(url) && !samePage(home, url)) {
      const answer = await step(() => fetchPage(home))
      const card = answer?.kind === 'page' && siteOf(answer.url) === siteOf(url) ? (await step(() => readCard(answer.html, answer.url)))?.owner : null
      // The front page's card is the site owner's, also where every page carries it: only
      // theirs if that is the address they gave.
      const front = new URL('/', url).href
      const owner = card?.url && samePage(card.url, front) && !samePage(home, front) ? null : card
      return { title, picture, author: { ...author, name: author.name ?? owner?.name ?? null, photo: author.photo ?? owner?.photo ?? null } }
    }
    if (!oembed) return { author, title, picture }
    const said = await step(() => askOembed(fetchJson, oembed))
    return { author: said?.author ? { ...said.author, photo: null } : author, title: title ?? said?.title ?? null, picture: picture ?? said?.picture ?? null }
  }

  return async function lookUp(user: { id: string; waits: boolean }, typed: string): Promise<Found> {
    const u = pageAddress(typedAddress(typed))
    if (!u) return { kind: 'refused', why: 'That is not a web address.' }
    const asked = u.href
    const here = known(asked)
    if (here) return here
    const had = cards.recent(user.id, asked, new Date().toISOString())
    if (had) return known(had.url) ?? { kind: 'card', card: had }
    if (busy.has(user.id) || busy.size >= MAX_OPEN) return { kind: 'bare', url: asked, why: BUSY }
    // The member's own share first, so that someone out of it uses none of everyone's.
    const own = user.waits ? waiting : members
    if (!own.take(user.id)) return { kind: 'bare', url: asked, why: TOO_MANY }
    if (!all.take()) {
      own.release(user.id)
      return { kind: 'bare', url: asked, why: TOO_MANY }
    }

    busy.add(user.id)
    const until = Date.now() + limitMs
    const open = new Set<Promise<unknown>>()
    const step: Step = async (work) => {
      const left = until - Date.now()
      if (left <= 0) return null
      const mine = work().catch(() => null)
      open.add(mine)
      void mine.then(() => open.delete(mine))
      return raceDeadline(mine, left).catch(() => null)
    }
    try {
      return await read(user.id, asked, step)
    } finally {
      // Not at the time limit: a page still in the queue holds its text in memory.
      if (open.size === 0) busy.delete(user.id)
      else void Promise.all(open).then(() => busy.delete(user.id))
    }
  }
}
