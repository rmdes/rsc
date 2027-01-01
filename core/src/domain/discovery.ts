import { mf2 } from 'microformats-parser'
import { mf2tojf2, type Jf2, type Jf2Value } from '@paulrobertlloyd/mf2tojf2'
import { eventOf, isPast } from './event.ts'
import { toParsedItem } from './ingest.ts'
import type { ParsedItem } from './ingest.ts'

export interface Discovered {
  feeds: { url: string; title: string | null }[]
  hentries: ParsedItem[]
}

const FEED_TYPES = new Set(['application/rss+xml', 'application/atom+xml', 'application/feed+json'])

// code-point-safe (plain .slice splits surrogate pairs); trim BEFORE cutting so
// whitespace never becomes a bare '…'; slice a bounded UTF-16 prefix before
// Array.from (bodies capped only by MAX_FEED_BYTES = 5 MB). Mirrors feed.ts:200.
export function truncate(s: string | null, n: number): string | null {
  const t = s?.trim()
  if (!t) return null
  const cp = Array.from(t.slice(0, n * 2 + 2))
  return cp.length > n ? cp.slice(0, n).join('').trimEnd() + '…' : t
}

export function parseInReplyTo(irt: unknown): {
  ref: string | null
  contextAuthor: string | null
  contextSnippet: string | null
} {
  let v = irt
  if (v && typeof v === 'object' && Array.isArray((v as { children?: unknown }).children)) {
    v = (v as { children: unknown[] }).children[0] // F1: multi-cite wrapper
  }
  const first = Array.isArray(v) ? v[0] : v
  if (typeof first === 'string') return { ref: first, contextAuthor: null, contextSnippet: null }
  if (first && typeof first === 'object') {
    const cite = first as { url?: unknown; author?: unknown; content?: unknown }
    const url = cite.url
    const ref = typeof url === 'string' ? url : Array.isArray(url) && typeof url[0] === 'string' ? url[0] : null // F2
    const author =
      cite.author && typeof cite.author === 'object' && typeof (cite.author as { name?: unknown }).name === 'string'
        ? (cite.author as { name: string }).name
        : typeof cite.author === 'string' ? cite.author : null
    if (!author) return { ref, contextAuthor: null, contextSnippet: null } // P4: no author → no renderable context
    const rawSnippet =
      cite.content && typeof cite.content === 'object' && typeof (cite.content as { text?: unknown }).text === 'string'
        ? (cite.content as { text: string }).text
        : typeof cite.content === 'string' ? cite.content
        : null
    return { ref, contextAuthor: author, contextSnippet: truncate(rawSnippet, 200) }
  }
  return { ref: null, contextAuthor: null, contextSnippet: null }
}

// A page may say a thing more than once; the first counts.
const first = (v: Jf2Value): Jf2Value => (Array.isArray(v) ? v[0] : v)
const words = (v: Jf2Value): string | undefined => {
  const s = first(v)
  return typeof s === 'string' && s ? s : undefined
}

function jf2Content(e: Jf2): string {
  const c = first(e.content)
  return (c && typeof c === 'object' && !Array.isArray(c) ? words(c.text) ?? words(c.html) : words(c)) ?? words(e.summary) ?? words(e.name) ?? ''
}

export function discoverFeed(html: string, pageUrl: string): Discovered {
  let parsed
  try {
    parsed = mf2(html, { baseUrl: pageUrl })
  } catch {
    return { feeds: [], hentries: [] }
  }

  // Autodiscovery: first alternate link whose type is a feed type (rel-urls is
  // populated in document order; hrefs are already absolute against baseUrl).
  const feeds = Object.entries(parsed['rel-urls'])
    .filter(([, info]) => info.rels.includes('alternate') && info.type && FEED_TYPES.has(info.type))
    .map(([url, info]) => ({ url: url.split('#')[0], title: info.title?.trim() || null }))

  // h-feed: convert to JF2 (which drops implied p-names — H1) and map entries.
  // A typed single entry is always itself, even when it carries children from nested
  // microformats (e.g. h-card). Everything else takes children.
  const jf2 = mf2tojf2(parsed)
  // Beside a feed there is often somebody's card, or a breadcrumb: then its posts are the feed's.
  const top: Jf2[] = jf2.type === 'entry' ? [jf2] : (jf2.children ?? []), lists = top.filter((e) => e.type === 'feed')
  const entries = top.some((e) => e.type === 'entry' || e.type === 'event') || lists.length !== 1 ? top : [lists[0].children ?? []].flat().filter((e): e is Jf2 => typeof e === 'object' && e !== null)
  const now = new Date().toISOString()
  const hentries = entries
    .flatMap((e) => {
      // RSC's own lists have posts that are events, both in one: of two types JF2 keeps the first.
      const event = e.type === 'event' || (e.type === 'entry' && e.start) ? eventOf(e as Record<string, unknown>) : null
      if (e.type !== 'entry' && !event) return []
      // Without a date of its own it would come in as of now, before all that is new.
      if (event && !e.published && isPast(event)) return []
      // An event's name is its title, also when it says nothing else.
      const content = event && !e.content && !e.summary ? '' : jf2Content(e)
      // mf2tojf2 already drops implied names; the !== content guard is belt-and-
      // suspenders so a name that duplicates the body never becomes a title.
      const name = words(e.name)
      const title = name && name !== content ? name : null
      const rawDate = words(e.published) ?? ''
      const url = words(e.url)
      const irt = e['in-reply-to']
      const { ref, contextAuthor, contextSnippet } = parseInReplyTo(irt)
      // `guid` stays `e.uid ?? e.url ?? fallbackGuid` (unchanged, v1-load-bearing);
      // the raw u-uid is surfaced ADDITIVELY for the v2 acquisition h-feed adapter.
      // Two dates of a series can share an address, and each is an event.
      const uid = words(e.uid) ?? (event && url && entries.filter((o) => o.type === 'event' && words(o.url) === url).length > 1 ? `${url} ${event.start}` : null)
      return { ...toParsedItem(uid ?? url, title, content, url ?? null, rawDate, now, ref, undefined, null, null, { author: contextAuthor, snippet: contextSnippet }), uid, event, categories: [e.category ?? []].flat() }
    })

  return { feeds, hentries }
}
