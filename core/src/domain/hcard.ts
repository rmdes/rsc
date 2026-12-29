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
const webAddress = (v: string | null): string | null => {
  const u = v && URL.canParse(v) ? new URL(v) : null
  return u && /^https?:$/.test(u.protocol) && !u.username && !u.password ? u.href : null
}

// One page under its usual spellings: http or https, www., a trailing slash.
export function samePage(a: string, b: string): boolean {
  const key = (v: string): string | null => {
    if (!URL.canParse(v)) return null
    const u = new URL(v)
    return `${u.host.replace(/^www\./, '')}${u.pathname.replace(/\/+$/, '')}${u.search}`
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

export function readProfile(html: string, page: string): PageProfile {
  const doc = mf2(html, { baseUrl: page }) as unknown as { items: Item[]; rels: Record<string, string[] | undefined> }
  const relMe = doc.rels.me ?? []
  const p = ownersCard(cardsIn(doc.items), page, relMe)
  if (!p) return { card: null, relMe }
  // Only these. An h-card may also carry a street address, birthday, phone or email.
  const inside = [p, ...(p.adr ?? []).filter(isItem).map((a) => a.properties ?? {})]
  const place = (name: string): string | null => inside.map((q) => first(q, name)).find(Boolean) ?? null
  const links = [page, ...(p.url ?? []).map(text), ...relMe].map(webAddress).filter((u): u is string => u !== null)
  return {
    relMe,
    card: {
      name: first(p, 'name'), photo: webAddress(first(p, 'photo')), bio: first(p, 'note'),
      role: first(p, 'job-title', 'role'), pronouns: first(p, 'pronouns', 'pronoun')?.replace(/^\((.*)\)$/, '$1') ?? null,
      place: [place('locality'), place('country-name')].filter(Boolean).join(', ') || null,
      links: links.filter((u, i) => links.findIndex((v) => samePage(u, v)) === i),
    },
  }
}
