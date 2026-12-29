// A stranger's page, read as a response or for its webmention endpoint. Runs in the page
// thread only (domain/page-worker.ts): the parsers are slow on hostile pages.
import { parse, type DefaultTreeAdapterTypes as Tree } from 'parse5'
import { baseOf, isElement, itemsIn, RAW, text, webAddress, type Item } from '../domain/hcard.ts'
import { cut } from '../domain/profile.ts'
import { siteOf, type Kind } from './rules.ts'
import type { ReadResponse } from './store.ts'

const MAX_NAME = 100
const MAX_CONTENT = 20_000
const LINK_ATTRS = new Set(['href', 'src', 'cite', 'poster', 'data'])
// What makes an element an item of its own to the parser (microformats2, and the old names).
const ROOT = /^(?:h-(?:[a-z0-9]+-)?[a-z]+(?:-[a-z]+)*|hentry|hfeed|vcard|vevent|hreview|hreview-aggregate|hproduct|hrecipe|hresume|adr|geo)$/
const KINDS: [string, Kind][] = [['in-reply-to', 'reply'], ['repost-of', 'repost'], ['like-of', 'like'], ['bookmark-of', 'bookmark']]

const attr = (e: Tree.Element, name: string): string | undefined => e.attrs.find((a) => a.name === name)?.value

// Items of this kind, as the parser sees it: the old names count only without an h- class.
const isKind = (classes: string[], name: string, old: string): boolean =>
  classes.includes(name) || (classes.includes(old) && !classes.some((c) => c.startsWith('h-') && ROOT.test(c)))

const TOP = 0, IN_FEED = 1, DEEPER = 2 // where an element is: in no item, directly in a top-level h-feed

// Every element in document order; inEntry: inside the page's entry, the first h-entry at
// the top or directly in the h-feed. A list of its own, not recursion. Template content is
// not among the child nodes.
function walk(doc: Tree.Document, visit: (e: Tree.Element, inEntry: boolean) => void): { base: string | null; entry: boolean } {
  let base: string | null = null
  let entry = false
  const queue: [Tree.ParentNode, number, boolean][] = [[doc, TOP, false]] // node, where, inside the entry
  while (queue.length) {
    let [node, where, inEntry] = queue.pop()!
    if (isElement(node as Tree.ChildNode)) {
      const e = node as Tree.Element
      const classes = (attr(e, 'class') ?? '').split(/\s+/)
      if (!entry && where !== DEEPER && isKind(classes, 'h-entry', 'hentry')) entry = inEntry = true
      if (classes.some((c) => ROOT.test(c))) where = where === TOP && isKind(classes, 'h-feed', 'hfeed') ? IN_FEED : DEEPER
      visit(e, inEntry)
    }
    node.childNodes = node.childNodes.filter((c) => {
      if (!isElement(c)) return true
      if (c.tagName === 'base') base ??= attr(c, 'href')?.trim() || null
      return c.tagName !== 'base' && !RAW.includes(c.tagName)
    })
    for (let i = node.childNodes.length - 1; i >= 0; i--) {
      const child = node.childNodes[i]
      if (isElement(child)) queue.push([child, where, inEntry])
    }
  }
  return { base, entry }
}

const resolve = (href: string, base: string): URL | null => (URL.canParse(href, base) ? new URL(href, base) : null)

// Query and fragment do not count: a stranger could otherwise name a target that a page
// does not contain, and so have its response removed.
const plain = (u: URL): string => `${u.protocol}//${u.host}${u.pathname}`

const props = (v: unknown): Item['properties'] => (typeof v === 'object' && v !== null ? (v as Item).properties : undefined)

function authorOf(v: unknown): { name: string | null; url: string } {
  const card = props(v)
  if (card) {
    return { name: text(card.name?.[0]), url: (card.url ?? []).map((u) => webAddress(text(u))).find(Boolean) ?? '' }
  }
  const s = text(v)
  // A string is a name or, from u-author, an address. about:blank stands for an unusable one.
  return s && URL.canParse(s) ? { name: null, url: webAddress(s) ?? '' } : { name: s, url: '' }
}

function contentOf(v: unknown): string {
  // e-content has its HTML; p-content is plain text and must not turn into HTML.
  const html = (v as { html?: unknown } | undefined)?.html
  const s = typeof html === 'string' ? html : (text(v) ?? '').replace(/[&<>]/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : '&gt;'))
  return Array.from(s.slice(0, 2 * MAX_CONTENT)).slice(0, MAX_CONTENT).join('')
}

// Null: the page has no link to the post. `post` is its plain address.
export function readResponse(html: string, page: string, post: string): Omit<ReadResponse, 'site'> | null {
  const doc = parse(html)
  const links: [string, boolean][] = []
  const { base: found, entry } = walk(doc, (e, inEntry) => {
    for (const a of e.attrs) if (LINK_ATTRS.has(a.name)) links.push([a.value, inEntry])
    e.attrs = e.attrs.filter((a) => a.name !== 'rel') // the parser's own list of rels is slow
  })
  const base = baseOf(found, page)
  const target = plain(new URL(post))
  const isPost = (v: string): boolean => { const u = resolve(v, base); return u !== null && plain(u) === target }
  let linked = false, held = false
  for (const [href, inEntry] of links) {
    if (held || (linked && !inEntry) || !isPost(href)) continue
    linked = true
    held = inEntry
  }
  if (!linked) return null

  const items = entry ? itemsIn(doc, base).flatMap((i) => (i.type?.includes('h-feed') ? [i, ...(i.children ?? [])] : [i])) : []
  const first = items.find((i) => i.type?.includes('h-entry'))?.properties
  // A property is an address, or an item (h-cite) with its own.
  const holds = (name: string): boolean => (first?.[name] ?? []).some((v) => [text(v), ...(props(v)?.url ?? []).map(text)].some((s) => s !== null && isPost(s)))
  const kind = KINDS.find(([name]) => holds(name))?.[1]
  // An entry that does not link the post says nothing about it: nobody is its author.
  const said = kind || held ? first ?? {} : {}
  const author = authorOf(said.author?.[0])
  const now = Date.now()
  const published = Date.parse(text(said.published?.[0]) ?? '')
  return {
    kind: kind ?? 'mention',
    page,
    authorName: cut(author.name, MAX_NAME) || siteOf(page),
    authorUrl: author.url,
    content: contentOf(said.content?.[0]),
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
