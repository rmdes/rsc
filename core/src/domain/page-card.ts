// What a page is, for the card above a reply (spec 2026-12-30-reply-to-any-page §2). Runs in
// the page thread only. Everything returned is plain text or an http(s) address.
import { html as spec, parse, type DefaultTreeAdapterTypes as Tree } from 'parse5'
import { cut as cutAtWord } from '@rsc/render/src/card-text.ts'
import { attr, authorOf, entryIn, RECEIVED, walk } from '../webmentions/read.ts'
import { baseOf, cardsIn, first, itemsIn, takeOutPrivate, text, webAddress, type Found } from './hcard.ts'
import { UNSEEN } from './profile.ts'
import { pageKey } from './same-page.ts'

export interface CardAuthor { name: string | null; url: string | null; photo: string | null }
export interface PageRead { title: string | null; summary: string | null; picture: string | null; author: CardAuthor | null; oembed: string | null }

const seen = (v: string | null | undefined): string => [...(v ?? '').slice(0, 20_000)].filter((ch) => !UNSEEN.test(ch) || /\s/.test(ch)).join('').replace(/\s+/g, ' ').trim()
export const short = (v: string | null | undefined, max: number): string | null => cutAtWord(seen(v), max) || null

// Whether an entry's or a card's address is this page. A page is often opened with a query added
// (utm_…), but a query in the address (/?p=1) names a page of its own, and a fragment a part of one.
function isPage(own: string, page: string): boolean {
  if (own.includes('#')) return false
  const bare = new URL(page)
  bare.search = ''
  const key = pageKey(own)
  return key === pageKey(page) || key === pageKey(bare.href)
}

// Not the p-name of a card or a cite inside the entry. walk has left only real h- classes.
function inEntryItself(e: Tree.Element): boolean {
  for (let p = e.parentNode; p && 'attrs' in p; p = p.parentNode) {
    const root = attr(p, 'class')?.split(' ').filter((c) => c.startsWith('h-') || c === 'vcard' || c === 'hentry') ?? []
    if (root.length) return root.includes('h-entry') || root.includes('hentry')
  }
  return false
}

export function readCard(html: string, page: string): PageRead {
  const doc = parse(html)
  const tags = new Map<string, string>() // the first of each
  let tab: string | null = null, oembed: string | null = null
  let marked = false // the parser gives an entry without u-url the address of a lone link in it
  let titled = false // and one without content its whole text as the name, so p-name is looked for
  const bookmarks: string[] = [] // the old hentry's own address
  const { base: found, alone } = walk(doc, (e, own) => {
    // An empty address is the page itself to the parser, and would make anyone its owner.
    if (e.tagName !== 'link') for (const a of e.attrs) if ((a.name === 'href' || a.name === 'value') && !a.value.trim()) a.value = '#'
    const classes = attr(e, 'class')?.split(' ') ?? []
    if (own && classes.includes('u-url')) marked = true
    if (own && classes.some((c) => c === 'p-name' || c === 'entry-title') && inEntryItself(e)) titled = true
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
  // page only if it is the only one and has a title.
  if (own.length > 0 ? !own.some((u) => isPage(u, page)) : !(alone && titled)) said = undefined

  let author: CardAuthor | null = null
  const by = said?.author?.[0] ?? (said && read.feed?.properties?.author?.[0])
  if (by !== undefined) {
    const { name, url } = authorOf(by)
    const photo = typeof by === 'object' && by !== null ? first((by as { properties?: Record<string, unknown[]> }).properties ?? {}, 'photo') : null
    author = { name: short(name, 100), url: url || null, photo: webAddress(photo) }
  } else {
    // The page's own h-card: not one in an entry or a cite, which may be a commenter's.
    const cards = cardsIn(items, ['h-entry', 'h-cite'])
    const urls = (c: (typeof cards)[number]): string[] => (c.url ?? []).map((u) => webAddress(text(u))).filter((u) => u !== null)
    const front = new URL('/', page).href
    const isFront = (u: string | null): boolean => u !== null && !u.includes('#') && pageKey(u) === pageKey(front)
    const card = cards.find((c) => urls(c).some((u) => isPage(u, page)))
      ?? (marks.relMe.some((u) => isFront(address(u))) ? cards.find((c) => urls(c).some(isFront)) : undefined)
    if (card) author = { name: short(first(card, 'name'), 100), url: urls(card)[0], photo: webAddress(first(card, 'photo')) }
    else if (tags.has('author')) author = { name: short(tags.get('author'), 100), url: null, photo: null }
  }
  if (author && !author.name && !author.url) author = null

  const name = seen(said && first(said, 'name')), content = seen(said && first(said, 'content'))
  // Many themes mark no title. For a note og:title may only name the author, as RSC's own does.
  const og = seen(tags.get('og:title'))
  const title = name || (og === author?.name ? '' : og)
  // A note's name is its whole text or a cut of it; without a name, og:title may be its beginning.
  // A heading the text merely begins with is a title.
  const stem = title.replace(/(…|\.\.\.)$/, '')
  const note = said !== undefined && content !== '' && content.startsWith(stem) && (name === '' || stem !== title || name === content)

  return {
    title: note ? null : short(title || tab, 200),
    summary: short((said && first(said, 'summary')) || (note ? content : null) || tags.get('og:description') || tags.get('description'), 300),
    picture: (said ? webAddress(first(said, 'featured')) ?? webAddress(first(said, 'photo')) : null) ?? address(tags.get('og:image')),
    author,
    oembed: said || author ? null : address(oembed),
  }
}
