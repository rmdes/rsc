import { mf2 } from 'microformats-parser'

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
interface Item { type?: string[]; properties?: Props; children?: Item[]; value?: unknown }
const isItem = (v: unknown): v is Item => typeof v === 'object' && v !== null && Array.isArray((v as Item).type)

// A property is a string, { value, alt } or a nested item with a value.
function text(v: unknown): string | null {
  const s = typeof v === 'object' && v !== null ? (v as { value?: unknown }).value : v
  const t = typeof s === 'string' ? s.replace(/\s+/g, ' ').trim() : ''
  return t || null
}
const first = (p: Props, ...names: string[]): string | null => {
  for (const n of names) for (const v of p[n] ?? []) { const t = text(v); if (t) return t }
  return null
}
const MAX_LINK = 2048
const webAddress = (v: string | null): string | null => {
  const u = v && URL.canParse(v) ? new URL(v) : null
  return u && /^https?:$/.test(u.protocol) && !u.username && !u.password && u.href.length <= MAX_LINK ? u.href : null
}

// One page under its usual spellings: http or https, www., a trailing slash.
export function samePage(a: string, b: string): boolean {
  const key = (v: string): string | null => {
    if (!URL.canParse(v)) return null
    const u = new URL(v)
    let end = u.pathname.length
    while (u.pathname[end - 1] === '/') end-- // not /\/+$/, whose time grows with the square of the slashes
    return `${u.host.replace(/^www\./, '')}${u.pathname.slice(0, end)}${u.search}`
  }
  const k = key(a)
  return k !== null && k === key(b)
}

function cardsIn(items: Item[]): Props[] {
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
function ownersCard(cards: Props[], page: string, relMe: string[]): Props | undefined {
  const has = (p: Props, name: string, match: (v: string) => boolean): boolean => (p[name] ?? []).some((v) => { const t = text(v); return t !== null && match(t) })
  const isPage = (v: string): boolean => samePage(v, page)
  const withPage = cards.filter((c) => has(c, 'url', isPage))
  return withPage.find((c) => has(c, 'uid', isPage))
    ?? cards.find((c) => has(c, 'url', (v) => relMe.some((r) => samePage(r, v))))
    ?? (withPage.length === 1 ? withPage[0] : undefined)
    ?? (cards.length === 1 ? cards[0] : undefined)
}

// Without a marked name the parser takes all the text of the card for one, private details
// included, and does not say so. They may be shown in other words than their value (a date
// written out, a phone number with spaces), so a digit or an @ is enough to drop the name.
function publicName(p: Props): string | null {
  const name = first(p, 'name')
  const hidden = ['email', 'tel', 'bday', 'adr', 'geo', 'key'].flatMap((n) => p[n] ?? [])
  if (!name || hidden.length === 0) return name
  return /[@\d]/.test(name) || hidden.some((v) => { const t = text(v); return t !== null && name.includes(t) }) ? null : name
}

// One unusable address anywhere (href, src, data, poster, a u- text, <base>) makes the
// parser throw, and real pages have them. It calls the global URL, in one go, so for that
// moment URL gives about:blank instead, which webAddress drops. A <base> may be relative.
function parse(html: string, page: string): { items: Item[]; rels: Record<string, string[] | undefined> } {
  const Real = globalThis.URL
  globalThis.URL = class extends Real {
    constructor(link: string | URL, base: string | URL = page) {
      const from = String(base).length <= MAX_LINK && Real.canParse(base, page) ? new Real(base, page) : page
      super(Real.canParse(link, from) ? link : 'about:blank', from)
    }
  }
  try {
    return mf2(html, { baseUrl: page }) as unknown as ReturnType<typeof parse>
  } finally {
    globalThis.URL = Real
  }
}

export function readProfile(html: string, page: string): PageProfile {
  if (!html) return { card: null, relMe: [] }
  const doc = parse(html, page)
  const relMe = (doc.rels.me ?? []).map(webAddress).filter((u) => u !== null)
  const p = ownersCard(cardsIn(doc.items), page, relMe)
  if (!p) return { card: null, relMe }
  // Only these. An h-card may also carry a street address, birthday, phone or email.
  const inside = [p, ...(p.adr ?? []).filter(isItem).map((a) => a.properties ?? {})]
  // An item in place of a plain value would give all its text, the street too.
  const place = (name: string): string | null => inside.map((q) => first({ [name]: q[name]?.filter((v) => !isItem(v)) }, name)).find(Boolean) ?? null
  const links = [...[page, ...(p.url ?? []).map(text)].map(webAddress).filter((u) => u !== null), ...relMe]
  return {
    relMe,
    card: {
      name: publicName(p), photo: webAddress(first(p, 'photo')), bio: first(p, 'note'),
      role: first(p, 'job-title', 'role'), pronouns: first(p, 'pronouns', 'pronoun')?.replace(/^\((.*)\)$/, '$1') ?? null,
      place: [place('locality'), place('country-name')].filter(Boolean).join(', ') || null,
      links: links.filter((u, i) => links.findIndex((v) => samePage(u, v)) === i),
    },
  }
}
