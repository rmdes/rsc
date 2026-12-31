// What a page is, for the card above a reply (spec 2026-12-30-reply-to-any-page §2). Runs in
// the page thread only. Everything returned is plain text or an http(s) address.
import { html as spec, parse } from 'parse5'
import { attr, authorOf, entryIn, RECEIVED, walk } from '../webmentions/read.ts'
import { ACTS } from '../webmentions/rules.ts'
import type { Does } from '../logical/types.ts'
import { eventOf, rsvpOf, type EventDto, type Rsvp } from './event.ts'
import { baseOf, cardsIn, first, itemsIn, takeOutPrivate, text, webAddress, type Found } from './hcard.ts'
import { isItsText, seen, short } from './profile.ts'
import { pageKey } from './same-page.ts'

export interface CardAuthor { name: string | null; url: string | null; photo: string | null }
// What the page's entry does with another page: likes, bookmarks, reposts, quotes or answers it.
export interface PageAct { does: Does; url: string; answer?: Rsvp | null }
// owner: the page's own h-card, whoever wrote the entry on it.
// event: the page is about one. Then title and summary are its own.
// shared: the picture for link cards elsewhere (OpenGraph), and whether it is no wide one.
export interface PageRead { title: string | null; summary: string | null; picture: string | null; shared: { image: string; whole: boolean } | null; act: PageAct | null; event: EventDto | null; author: CardAuthor | null; owner: CardAuthor | null; oembed: string | null }

// Whether an entry's own address is this page. A page is often opened with a query added
// (utm_…), but a query in the entry's address (/?p=1) names a page of its own, and a fragment a part of one.
function isPage(own: string, page: string): boolean {
  if (own.includes('#')) return false
  const bare = new URL(page)
  bare.search = ''
  const key = pageKey(own)
  return key === pageKey(page) || key === pageKey(bare.href)
}

// What can hold the address of a u- property.
const ADDRESS_ATTRS = new Set(['href', 'src', 'data', 'value', 'poster'])
// The addresses a card is made from. No others: u-email and its like must keep their class to be taken out.
const USED = /^(?:url|u-(?:url|uid|author|photo|featured))$/
const ITEM = /^(?:h-.*|vcard|hentry)$/

function actOf(said: Record<string, unknown[] | undefined>): PageAct | null {
  for (const [name, does] of ACTS) {
    const target = said[name]?.[0]
    const cited = typeof target === 'object' && target !== null ? (target as { properties?: Record<string, unknown[] | undefined> }).properties?.url?.[0] : null
    const url = webAddress(text(cited)) ?? webAddress(text(target))
    if (!url) continue
    const answer = does === 'reply' ? rsvpOf(text(said.rsvp?.[0])) : null
    return answer ? { does: 'rsvp', url, answer } : { does, url }
  }
  return null
}

type Item = ReturnType<typeof itemsIn>[number]
// The one event a page is about: the one with its address, or the only one there is if that names no other
// page. Some put it inside the entry. A list of events is no event, and one beside a post is not what the page is
// about. entry: the page's own.
function eventIn(items: Item[], page: string, entry: Item | undefined, any: boolean): Record<string, unknown[] | undefined> | null {
  const near = items.flatMap((i) => [i, ...(i.type?.includes('h-feed') ? [] : i.children ?? [])]).filter((i) => i.type?.includes('h-event')).map((i) => i.properties ?? {})
  const at = (p: Record<string, unknown[] | undefined>): string[] => (p.url ?? []).map((u) => webAddress(text(u))).filter((u) => u !== null)
  const own = near.filter((p) => at(p).some((u) => isPage(u, page)))
  if (own.length === 1) return own[0]
  const alone = near.length === 1 && at(near[0]).length === 0 ? near[0] : null
  return alone && (!any || entry?.children?.some((c) => c.properties === alone)) ? alone : null
}

export function readCard(html: string, page: string): PageRead {
  const doc = parse(html)
  const tags = new Map<string, string>() // the first of each
  let tab: string | null = null, oembed: string | null = null
  let marked = false // the parser gives an entry without u-url the address of a lone link in it
  const bookmarks: string[] = [] // the old hentry's own address
  const { base: found, alone } = walk(doc, (e, own) => {
    // An empty address (or a bare "?") is the page itself to the parser, and would make anyone
    // its owner. It goes, and with it such a class, or the element's text would stand in.
    e.attrs = e.attrs.filter((a) => (a.name !== 'href' && a.name !== 'src') || !['', '?'].includes(a.value.trim()))
    const classes = attr(e, 'class')?.split(' ') ?? []
    if (!classes.some((c) => ITEM.test(c)) && !e.attrs.some((a) => ADDRESS_ATTRS.has(a.name) && !['', '?'].includes(a.value.trim()))) {
      for (const a of e.attrs) if (a.name === 'class') a.value = classes.filter((c) => !USED.test(c)).join(' ')
    }
    if (own && attr(e, 'class')?.split(' ').includes('u-url')) marked = true
    if (own && attr(e, 'rel')?.toLowerCase().split(/\s+/).includes('bookmark')) bookmarks.push(attr(e, 'href') ?? '')
    if (e.tagName === 'meta') {
      const name = (attr(e, 'property') ?? attr(e, 'name') ?? '').toLowerCase(), content = attr(e, 'content')?.trim()
      if (content && !tags.has(name)) tags.set(name, content)
    } else if (e.tagName === 'title' && e.namespaceURI === spec.NS.HTML) {
      tab ??= e.childNodes.map((c) => (c.nodeName === '#text' ? (c as { value: string }).value : '')).join('')
    } else if (e.tagName === 'link' && attr(e, 'type')?.toLowerCase() === 'application/json+oembed') {
      oembed ??= attr(e, 'href') ?? null
    }
  }, true)
  const base = baseOf(found, page)
  const address = (v: string | null | undefined): string | null => (v && URL.canParse(v, base) ? webAddress(new URL(v, base).href) : null)

  const marks: Found = { base: null, relMe: [], cards: false }
  takeOutPrivate(doc, marks, false, false, RECEIVED)
  const items = itemsIn(doc, base)
  const read = entryIn(items)
  let said = read.entry?.properties
  const own = [...(marked ? said?.url ?? [] : []).map((u) => webAddress(text(u))), ...bookmarks.map(address)].filter((u) => u !== null)
  // A home page lists posts, and a page comments. An entry without an address of its own is the
  // page only if it is the only one and has a name and a content that differ: the parser makes
  // a name up only where there is no content, so such a name was marked.
  const titled = said !== undefined && seen(first(said, 'content')) !== '' && !['', seen(first(said, 'content'))].includes(seen(first(said, 'name')))
  if (own.length > 0 ? !own.some((u) => isPage(u, page)) : !(alone && titled)) said = undefined

  const about = eventIn(items, page, said && read.entry, read.entry !== undefined), event = about && eventOf(about)
  if (event) said = about! // its name, words and picture

  // The page's own h-card: not one in an entry or a cite, which may be a commenter's.
  const cards = cardsIn(items, ['h-entry', 'h-cite'])
  const urls = (c: (typeof cards)[number]): string[] => (c.url ?? []).map((u) => webAddress(text(u))).filter((u) => u !== null)
  // Here the query counts: the card of the front page is not that of /?p=5.
  const is = (address: string) => (u: string | null): boolean => u !== null && !u.includes('#') && pageKey(u) === pageKey(address)
  const find = (ok: (u: string) => boolean): CardAuthor | null => {
    for (const card of cards) {
      const url = urls(card).find(ok)
      if (url) return { name: short(first(card, 'name'), 100), url, photo: webAddress(first(card, 'photo')) }
    }
    return null
  }
  const isFront = is(new URL('/', page).href)
  const owner = find(is(page)) ?? (marks.relMe.some((u) => isFront(address(u))) ? find(isFront) : null)

  let author = owner
  const by = said?.author?.[0] ?? (said && read.feed?.properties?.author?.[0])
  if (by !== undefined) {
    const { name, url } = authorOf(by)
    const photo = typeof by === 'object' && by !== null ? first((by as { properties?: Record<string, unknown[]> }).properties ?? {}, 'photo') : null
    author = { name: short(name, 100), url: url || null, photo: webAddress(photo) }
  } else if (!owner && tags.has('author')) author = { name: short(tags.get('author'), 100), url: null, photo: null }
  if (author && !author.name && !author.url) author = null

  const name = seen(said && first(said, 'name')), content = seen(said && first(said, 'content'))
  const title = name || seen(tags.get('og:title')) // many themes mark no title
  // A note's name is its whole text or a cut of it; without a name, og:title may be its beginning.
  const note = said !== undefined && isItsText(title, content, name === '')

  const image = address(tags.get('og:image:secure_url') ?? tags.get('og:image') ?? tags.get('og:image:url') ?? tags.get('twitter:image'))
  const [width, height] = ['width', 'height'].map((side) => Number(tags.get(`og:image:${side}`)))
  const whole = width > 0 && height > 0 ? width / height < 1.5 : tags.get('twitter:card') === 'summary'

  return {
    title: note ? null : short(title || tab, 200),
    summary: short((said && first(said, 'summary')) || (note || event ? content : null) || tags.get('og:description') || tags.get('description'), 300),
    picture: (said ? webAddress(first(said, 'featured')) ?? webAddress(first(said, 'photo')) : null) ?? address(tags.get('og:image')),
    shared: image ? { image, whole } : null,
    act: said && !event ? actOf(said) : null,
    event,
    author,
    owner,
    oembed: said || author ? null : address(oembed),
  }
}
