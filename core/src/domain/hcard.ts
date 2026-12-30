import { mf2 } from 'microformats-parser'
import { parse, serialize, type DefaultTreeAdapterTypes as Tree } from 'parse5'
import { pageKey } from './same-page.ts'

// What a web page says about its owner. Runs in the page thread (page-worker.ts):
// the parser is slow on hostile pages.

export interface HCard {
  name: string | null
  photo: string | null
  bio: string | null
  role: string | null
  pronouns: string | null
  place: string | null
  links: string[]
}
export interface PageProfile { card: HCard | null; relMe: string[] }

type Props = Record<string, unknown[] | undefined>
export interface Item { type?: string[]; properties?: Props; children?: Item[]; value?: unknown }
const isItem = (v: unknown): v is Item => typeof v === 'object' && v !== null && Array.isArray((v as Item).type)

// A property is a string, { value, alt } or a nested item with a value.
export function text(v: unknown): string | null {
  const s = typeof v === 'object' && v !== null ? (v as { value?: unknown }).value : v
  const t = typeof s === 'string' ? s.replace(/\s+/g, ' ').trim() : ''
  return t || null
}
export const first = (p: Props, ...names: string[]): string | null => {
  for (const n of names) for (const v of p[n] ?? []) { const t = text(v); if (t) return t }
  return null
}
const MAX_LINK = 2048
export const webAddress = (v: string | null): string | null => {
  const u = v && URL.canParse(v) ? new URL(v) : null
  return u && /^https?:$/.test(u.protocol) && !u.username && !u.password && u.href.length <= MAX_LINK ? u.href : null
}

// Web addresses only, the first spelling of each page.
export function distinct(addresses: (string | null)[]): string[] {
  const found = new Map<string | null, string>()
  for (const u of addresses.map(webAddress)) if (u && !found.has(pageKey(u))) found.set(pageKey(u), u)
  return [...found.values()]
}

export function cardsIn(items: Item[]): Props[] {
  const found: Props[] = []
  const queue = [...items]
  for (let i = 0; i < queue.length; i++) {
    const { type, properties = {}, children = [] } = queue[i]
    if (type?.includes('h-card')) found.push(properties)
    queue.push(...Object.values(properties).flatMap((v) => (v ?? []).filter(isItem)), ...children)
  }
  return found
}

// https://microformats.org/wiki/representative-h-card-parsing, then: the only card there is.
// onlyByAddress: without that last resort, whose card may be a commenter's.
export function ownersCard(cards: Props[], page: string, relMe: string[], onlyByAddress = false): Props | undefined {
  const has = (p: Props, name: string, match: (v: string) => boolean): boolean => (p[name] ?? []).some((v) => { const t = text(v); return t !== null && match(t) })
  const pageIs = pageKey(page)
  const isPage = (v: string): boolean => pageKey(v) === pageIs
  const mine = new Set(relMe.map(pageKey))
  const withPage = cards.filter((c) => has(c, 'url', isPage))
  return withPage.find((c) => has(c, 'uid', isPage))
    ?? cards.find((c) => has(c, 'url', (v) => mine.has(pageKey(v))))
    ?? (withPage.length === 1 ? withPage[0] : undefined)
    ?? (!onlyByAddress && cards.length === 1 ? cards[0] : undefined)
}

// An h-card may also carry a birthday, phone, email or street. They go before any text is
// read: a bio, or a name nobody marked, is all the text inside it, private parts included.
const PRIVATE = '(?:email|tel|bday|anniversary|geo|latitude|longitude|street-address|extended-address|post-office-box|postal-code|key|impp)'
const MARKED_PRIVATE = new RegExp(`^(?:p|u|dt|e|h)-${PRIVATE}$`)
const OLD_PRIVATE = new RegExp(`^${PRIVATE}$`) // hCard 1 has no prefix: elsewhere on a page, "key" is only styling
const CARD = /^(?:h-card|vcard)$/
const ADDRESS = /^(?:(?:p|u|dt|e|h)-)?adr$/
export const RAW = ['noscript', 'iframe', 'noembed', 'noframes', 'xmp', 'textarea', 'title'] // their markup is one piece of text here
const TOWN = /^(?:p-)?(?:locality|country-name)$/

export interface Found { base: string | null; relMe: string[]; cards: boolean }
// A name that is the email link too: <a class="p-name u-email" href="mailto:…">Jane Doe</a>.
// Its text is the name, unless it looks like the address or a number.
const isNameOnly = (e: Tree.Element): boolean =>
  e.childNodes.length > 0 && e.childNodes.every((c) => c.nodeName === '#text' && !/[@\d]/.test((c as Tree.TextNode).value))
export const isElement = (n: Tree.ChildNode): n is Tree.Element => 'tagName' in n

// Takes the private elements out, and from an address everything but town and country.
// Notes the links and the base on the way: the parser reads rel by its exact spelling.
// drop: classes whose elements go too, with all they hold.
export function takeOutPrivate(node: Tree.ParentNode, found: Found, inCard = false, inAddress = false, drop?: RegExp): void {
  node.childNodes = node.childNodes.filter((child) => {
    if (!isElement(child)) return !inAddress
    if (RAW.includes(child.tagName)) return false
    const attr = (name: string): string => child.attrs.find((a) => a.name === name)?.value ?? ''
    const classes = attr('class').toLowerCase().split(/\s+/)
    const is = (kind: RegExp): boolean => classes.some((c) => kind.test(c))
    if (drop && is(drop)) return false
    if (classes.includes('p-name') && classes.includes('u-email') && isNameOnly(child)) child.attrs = [{ name: 'class', value: 'p-name' }]
    else if (is(MARKED_PRIVATE) || (inCard && is(OLD_PRIVATE))) return false
    const href = attr('href').trim()
    if (child.tagName === 'base') {
      found.base ??= href || null
      return false
    }
    if (['a', 'area', 'link'].includes(child.tagName) && href && !href.startsWith('#') && attr('rel').toLowerCase().split(/\s+/).includes('me')) found.relMe.push(href)
    child.attrs = child.attrs.filter((a) => a.name !== 'rel') // read above; the parser's own list is slow
    const card = is(CARD)
    const address = !card && is(ADDRESS)
    const hidden = address || (inAddress && !card && !is(TOWN))
    if (card) found.cards = true
    takeOutPrivate(child, found, inCard || card, hidden, drop)
    return !hidden || child.childNodes.some(isElement)
  })
}

// What relative addresses count from. A base that is too long makes them unusable; a
// broken one is ignored, as in a browser.
export function baseOf(base: string | null, page: string): string {
  if (base === null || !URL.canParse(base, page)) return page
  const u = new URL(base, page)
  if (!/^https?:$/.test(u.protocol)) return page
  return u.href.length > MAX_LINK ? 'about:blank' : u.href
}

// The parser throws on one unusable address anywhere, also in a poster or in the text of a
// u- property, and real pages have them. It calls the global URL, in one go, so for that
// moment URL gives about:blank instead, which webAddress drops.
export function itemsIn(doc: Tree.Document, baseUrl: string): Item[] {
  // The parser refuses a body without elements, such as <body class="h-card">Jane</body>.
  const body = doc.childNodes.filter(isElement).flatMap((n) => n.childNodes).filter(isElement).find((n) => n.tagName === 'body')
  const html = serialize(doc) + (body?.childNodes.some(isElement) ? '' : '<wbr>')
  const Real = globalThis.URL
  globalThis.URL = class extends Real {
    constructor(link: string | URL, base?: string | URL) {
      super(Real.canParse(link, base) ? link : 'about:blank', base)
    }
  }
  try {
    return mf2(html, { baseUrl }).items as Item[]
  } finally {
    globalThis.URL = Real
  }
}

const MAX_REL_ME = 1000

export function readProfile(html: string, page: string): PageProfile {
  const doc = parse(html)
  const found: Found = { base: null, relMe: [], cards: false }
  takeOutPrivate(doc, found)
  const base = baseOf(found.base, page)
  const relMe = distinct(found.relMe.map((u) => (URL.canParse(u, base) ? new URL(u, base).href : null))).slice(0, MAX_REL_ME)
  if (!found.cards) return { card: null, relMe }
  const items = itemsIn(doc, base)
  const p = ownersCard(cardsIn(items), page, relMe)
  if (!p) return { card: null, relMe }
  const inside = [p, ...(p.adr ?? []).filter(isItem).map((a) => a.properties ?? {})]
  const place = (name: string): string | null => inside.map((q) => first(q, name)).find(Boolean) ?? null
  return {
    relMe,
    card: {
      name: first(p, 'name'), photo: webAddress(first(p, 'photo')), bio: first(p, 'note'),
      role: first(p, 'job-title', 'role'), pronouns: first(p, 'pronouns', 'pronoun')?.replace(/^\((.*)\)$/, '$1') ?? null,
      place: [place('locality'), place('country-name')].filter(Boolean).join(', ') || null,
      links: distinct([page, ...(p.url ?? []).map(text), ...relMe]),
    },
  }
}
