// A stranger's page, read as a response or for its webmention endpoint. Runs in the page
// thread only (domain/page-worker.ts): the parsers are slow on hostile pages.
import { parse, type DefaultTreeAdapterTypes as Tree } from 'parse5'
import { baseOf, isElement, itemsIn, RAW, text, webAddress, type Item } from '../domain/hcard.ts'
import { cut } from '../domain/profile.ts'
import { rsvpOf } from '../domain/event.ts'
import { pictureAddress, KINDS, siteOf } from './rules.ts'
import type { ReadResponse } from './store.ts'

const MAX_NAME = 100
const MAX_CONTENT = 20_000
const LINK_ATTRS = new Set(['href', 'src', 'cite', 'poster', 'data'])
// What makes an element an item of its own: the known microformats and the parser's old names.
// Other h-* classes (Tailwind's h-full) and the old item, adr and geo, common names
// for any wrapper, are taken out before the parser can see them.
const ROOT = /^(?:h-(?:entry|feed|card|cite|event|adr|geo|item|product|recipe|resume|review|review-aggregate)|hentry|hfeed|hnews|hproduct|hresume|hreview|hreview-aggregate|vcard|vevent)$/
// Not shown to the parser: the old item, adr and geo, and "include", which makes it copy
// elements from elsewhere (as do the two attributes).
const HIDDEN = /^(?:item|adr|geo|include)$/
const INCLUDES = new Set(['itemref', 'headers'])
// Makes an item a property of the one around it (and in an old hfeed, so do the three names).
const PROPERTY = /^(?:(?:p|u|e|dt)-.*|author|photo|url)$/
// What a page shows of others: a link in there is not its author's.
export const RECEIVED = /^[up]-(?:comment|like|repost)$/

export const attr = (e: Tree.Element, name: string): string | undefined => e.attrs.find((a) => a.name === name)?.value

// Items of this kind, as the parser sees it: the old names count only without an h- class.
const isKind = (classes: string[], name: string, old: string): boolean =>
  classes.includes(name) || (classes.includes(old) && !classes.some((c) => c.startsWith('h-') && ROOT.test(c)))

const TOP = 0, IN_FEED = 1, DEEPER = 2 // where an element is: in no item, directly in a top-level h-feed

// Every element in document order; own: part of what the page's entry says itself. The entry
// is the first h-entry at the top or directly in the h-feed. Every other one there is emptied
// afterwards, so the parser cannot take a different one. A list of its own, not recursion.
// Template content is not among the child nodes. alone: there is no other entry. cardAddresses:
// inside an h-card the old adr and geo stay, for takeOutPrivate to see. isEvent: the page has no entry, and its
// h-event stands for one.
export function walk(doc: Tree.Document, visit: (e: Tree.Element, own: boolean) => void, cardAddresses = false, isEvent = false): { base: string | null; entry: boolean; alone: boolean } {
  let base: string | null = null
  let entry = false
  const others: Tree.Element[] = []
  const queue: [Tree.ParentNode, number, boolean, boolean, boolean][] = [[doc, TOP, false, false, false]] // node, where, inside the entry, inside others' words, inside a card
  while (queue.length) {
    let [node, where, inEntry, received, inCard] = queue.pop()!
    if (isElement(node as Tree.ChildNode)) {
      const e = node as Tree.Element
      e.attrs = e.attrs.filter((x) => !INCLUDES.has(x.name))
      let classes = (attr(e, 'class') ?? '').split(/\s+/).filter((c) => c && (c.startsWith('h-') ? ROOT.test(c) : !HIDDEN.test(c) || (inCard && (c === 'adr' || c === 'geo'))))
      if (inEntry) received ||= classes.some((c) => RECEIVED.test(c))
      // Both a feed and an entry is a feed.
      if (isKind(classes, 'h-feed', 'hfeed')) classes = classes.filter((c) => c !== 'h-entry' && c !== 'hentry')
      if (where !== DEEPER && (isEvent ? classes.includes('h-event') : isKind(classes, 'h-entry', 'hentry'))) {
        if (entry) others.push(e)
        else {
          entry = inEntry = true
          classes = classes.filter((c) => !PROPERTY.test(c)) // so that it is always a child of the feed
        }
      }
      // Always written back: the parser splits classes on a single space only.
      for (const x of e.attrs) if (x.name === 'class') x.value = classes.join(' ')
      if (classes.some((c) => ROOT.test(c))) where = where === TOP && isKind(classes, 'h-feed', 'hfeed') ? IN_FEED : DEEPER
      inCard ||= cardAddresses && classes.some((c) => c === 'h-card' || c === 'vcard')
      visit(e, inEntry && !received)
    }
    node.childNodes = node.childNodes.filter((c) => {
      if (!isElement(c) || c.tagName !== 'base') return true
      base ??= attr(c, 'href')?.trim() || null
      return false
    })
    // Markup kept as text is not read; the element's own addresses are.
    if (RAW.includes((node as Tree.Element).tagName)) node.childNodes = []
    for (let i = node.childNodes.length - 1; i >= 0; i--) {
      const child = node.childNodes[i]
      if (isElement(child)) queue.push([child, where, inEntry, received, inCard])
    }
  }
  for (const e of others) { e.attrs = []; e.childNodes = [] }
  return { base, entry, alone: others.length === 0 }
}

const resolve = (href: string, base: string): URL | null => (URL.canParse(href, base) ? new URL(href, base) : null)

// Query and fragment do not count: a stranger could otherwise name a target that a page
// does not contain, and so have its response removed.
const plain = (u: URL): string => `${u.protocol}//${u.host}${u.pathname}`

const props = (v: unknown): Item['properties'] => (typeof v === 'object' && v !== null ? (v as Item).properties : undefined)

// picture: https only; the reader's browser loads it from there.
export function authorOf(v: unknown): { name: string | null; url: string; picture: string | null } {
  const card = props(v)
  if (card) {
    return { name: text(card.name?.[0]), url: (card.url ?? []).map((u) => webAddress(text(u))).find(Boolean) ?? '', picture: pictureAddress(text(card.photo?.[0])) }
  }
  const s = text(v)
  // A string is a name or, from u-author, an address. about:blank stands for an unusable one.
  return s && /^(?:https?|javascript|data|mailto|about):/i.test(s) ? { name: null, url: webAddress(s) ?? '', picture: null } : { name: s, url: '', picture: null }
}

const asText = (s: string): string => s.replace(/[&<>]/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : '&gt;'))

// e-content has its HTML. p-content, a summary and a title are plain text and must not turn into HTML.
function contentOf(said: NonNullable<Item['properties']>): string {
  const html = (said.content?.[0] as { html?: unknown } | undefined)?.html
  const s = (typeof html === 'string' ? html : asText(text(said.content?.[0]) ?? ''))
    || asText(text(said.summary?.[0]) ?? text(said.name?.[0]) ?? '')
  return Array.from(s.slice(0, 2 * MAX_CONTENT)).slice(0, MAX_CONTENT).join('')
}

// The entry the walk left, and the feed it is in.
export function entryIn(items: Item[], type = 'h-entry'): { entry?: Item; feed?: Item } {
  const isEntry = (i: Item): boolean => i.type?.includes(type) ?? false
  for (const item of items) {
    if (isEntry(item)) return { entry: item }
    if (!item.type?.includes('h-feed')) continue
    const entry = item.children?.find(isEntry)
    if (entry) return { entry, feed: item }
  }
  return {}
}

// Null: the page has no link to the post. `post` is its plain address, `answers` the page that
// the post itself replies to.
export function readResponse(html: string, page: string, post: string, answers: string | null = null): Omit<ReadResponse, 'site'> | null {
  const doc = parse(html), isEvent = !/\bh-?entry\b/.test(html)
  const links: [string, boolean][] = []
  const { base: found, entry } = walk(doc, (e, own) => {
    for (const a of e.attrs) if (LINK_ATTRS.has(a.name)) links.push([a.value, own])
    e.attrs = e.attrs.filter((a) => a.name !== 'rel') // the parser's own list of rels is slow
  }, false, isEvent)
  const base = baseOf(found, page)
  const target = plain(new URL(post))
  const isPost = (v: string): boolean => { const u = resolve(v, base); return u !== null && plain(u) === target }
  let linked = false, held = false
  for (const [href, own] of links) {
    if (held || (linked && !own) || !isPost(href)) continue
    linked = true
    held = own
  }
  if (!linked) return null

  const read = entry ? entryIn(itemsIn(doc, base), isEvent ? 'h-event' : undefined) : {}
  const first = read.entry?.properties
  // A property is an address, or an item (h-cite) with its own.
  const holds = (name: string, is = isPost): boolean => (first?.[name] ?? []).some((v) => [text(v), ...(props(v)?.url ?? []).map(text)].some((s) => s !== null && is(s)))
  // Micro.blog shows a whole conversation, where every answer replies to the first post and names
  // who it is for by a link to their site. It is for our post if that post replies to the same page.
  const ourHost = new URL(post).hostname
  const toUs = !held && answers !== null && URL.canParse(answers)
    && links.some(([href, own]) => own && resolve(href, base)?.hostname === ourHost)
    && holds('in-reply-to', (v) => resolve(v, base)?.href === new URL(answers).href)
  // An answer to something else, with our post only beside it: not about us. Micro.blog tells every
  // post in a conversation of each answer in it.
  const elsewhere = (v: string): boolean => { const u = resolve(v, base); return u !== null && ![target, plain(new URL(page))].includes(plain(u)) }
  if (!held && !toUs && holds('in-reply-to', elsewhere)) return null
  // Any other entry that does not link the post says nothing about it: nobody is its author.
  const kind = toUs ? 'reply' : held ? KINDS.find(([name]) => holds(name))?.[1] : undefined
  const said = held || toUs ? first ?? {} : {}
  const author = authorOf(said.author?.[0] ?? (held || toUs ? read.feed?.properties?.author?.[0] : undefined))
  const now = Date.now()
  const published = Date.parse(text(said.published?.[0]) ?? '')
  const answer = kind === 'reply' ? rsvpOf(text(said.rsvp?.[0])) : null
  return {
    kind: kind ?? 'mention',
    ...(answer && { answer, wordless: !text(said.content?.[0])?.trim() }),
    page,
    authorName: cut(author.name, MAX_NAME) || siteOf(page),
    authorUrl: author.url,
    picture: author.picture,
    content: contentOf(said),
    publishedAt: new Date(published <= now ? published : now).toISOString(),
  }
}

// https://www.w3.org/TR/webmention/#sender-discovers-receiver-webmention-endpoint, from
// the first <link> or <a> on. The Link header is the sender's part.
export function readEndpoint(html: string, page: string): string | null {
  let href: string | undefined
  const { base } = walk(parse(html), (e) => {
    if (href === undefined && (e.tagName === 'link' || e.tagName === 'a') && attr(e, 'rel')?.toLowerCase().split(/\s+/).includes('webmention')) href = attr(e, 'href')
  })
  if (href === undefined) return null
  // An empty address is the page itself, also where there is a <base>.
  return webAddress((href.trim() ? resolve(href, baseOf(base, page)) : resolve('', page))?.href ?? null)
}

// Where the login server of a page describes itself, and where the page takes posts by Micropub
// (domain/website-login.ts). Only in <head>: below it, some sites let others write.
export interface SiteLinks { login: string | null; micropub: string | null }
export function readLogin(html: string, page: string): SiteLinks {
  const found = new Map<string, string>()
  const { base } = walk(parse(html), (e) => {
    if (e.tagName !== 'link' || (e.parentNode as Tree.Element | null)?.tagName !== 'head') return
    const href = attr(e, 'href')?.trim()
    if (href) for (const rel of attr(e, 'rel')?.toLowerCase().split(/\s+/) ?? []) if (!found.has(rel)) found.set(rel, href)
  })
  const at = (rel: string): string | null => (found.has(rel) ? webAddress(resolve(found.get(rel)!, baseOf(base, page))?.href ?? null) : null)
  return { login: at('indieauth-metadata'), micropub: at('micropub') }
}
