// The words of a post as Mastodon and Bluesky take them (spec 2026-12-30-other-networks §3).
// Pure. It runs in the main thread, so everything here stays linear in the length of the post.
import { parse, type DefaultTreeAdapterTypes as Tree } from 'parse5'
import { sanitize } from '@rsc/render/src/render.ts'
import { firstLink as firstLinkNotOn, trimEnd } from '../link-cards/pick.ts'
import { siteOf, webUrl } from '../webmentions/rules.ts'
import { isMention, linksIn, textOf } from '../webmentions/send.ts'
import type { Network } from './types.ts'

export interface CopyOptions {
  url: string // of the RSC post
  limit: number // in the network's own way of counting
  linkBack: boolean // false: only a text that was cut leads to the RSC post
  answers: string | null // the page this post answers, put first
}
export interface LinkFacet { byteStart: number; byteEnd: number; uri: string }
export interface TagFacet { byteStart: number; byteEnd: number; tag: string }
// links and tags only for Bluesky: Mastodon finds its own in the text.
export interface CopyText { text: string; links: LinkFacet[]; tags: TagFacet[] }

interface Span { start: number; end: number }
interface LinkSpan extends Span { uri: string; own: boolean; member: boolean } // own: its words are its address
interface Counted extends Span { cost: number }

const BLUESKY_BYTES = 3000
const MASTODON_ADDRESS = 23
const JOINER = '\u2060'

// As Mastodon finds them, or the count would be wrong.
const ADDRESS = /(?<![\p{L}\p{N}@$#])https?:\/\/(?:[^\s<>()]+|\([^\s<>()]*\))+/giu
const NO_ADDRESS_END = '?!*"\'「」;:=,.$%[]~&|@'
const NAME = /(?<![=/\p{L}\p{M}\p{N}_])@([a-z0-9_]+(?:[.-]+[a-z0-9_]+)*)(@[\p{L}\p{M}\p{N}_]+(?:[.-]+[\p{L}\p{M}\p{N}_]+)*)?/giu
const TAG = /(?<![^\s\p{Ps}\p{Pi},])#([\p{L}\p{M}\p{N}_]+)/gu
const MAX_TAG = 64

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
const graphemes = (s: string): number => [...segmenter.segment(s)].length
const bytes = (s: string): number => Buffer.byteLength(s, 'utf8')

const FAR = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'blockquote', 'pre', 'table']) // an empty line around it
const LISTS = new Set(['ul', 'ol'])
const NEAR = new Set(['li', 'tr']) // a line of its own

// The words of the HTML, where its links are, and what is code.
function walk(html: string, network: Network): { text: string; links: LinkSpan[]; code: Span[] } {
  let text = ''
  const links: LinkSpan[] = [], code: Span[] = []
  // What stands before the next word. Kept back, so that nothing hangs at an end.
  let breaks = 0, space = false, mark = '', codeLines = 0
  let link: LinkSpan | null = null, inCode = 0, inPre = 0, inList = 0, pictured = false

  const put = (words: string): void => {
    if (text && breaks) text += '\n'.repeat(breaks)
    else if (text && space) text += ' '
    text += mark + '\n'.repeat(codeLines)
    breaks = codeLines = 0
    space = false
    mark = ''
    if (link && link.start < 0) link.start = text.length
    if (inCode) code.push({ start: text.length, end: text.length + words.length })
    text += words
  }
  const say = (value: string): void => {
    if (inPre) {
      const words = trimEnd(value, '\n')
      if (words) put(words)
      codeLines += value.length - words.length
      return
    }
    const words = value.replace(/[ \t\n\f\r]+/g, ' ')
    const from = words.startsWith(' ') ? 1 : 0
    const to = words.length - (words.length > 1 && words.endsWith(' ') ? 1 : 0)
    space ||= from === 1
    if (from < to) {
      put(words.slice(from, to))
      space = to < words.length
    }
  }

  const queue: (Tree.Node | (() => void))[] = [parse(html)] // not parseFragment, see linksIn
  for (let node = queue.pop(); node; node = queue.pop()) {
    if (typeof node === 'function') { node(); continue }
    if (node.nodeName === '#text') { say((node as Tree.TextNode).value); continue }
    if (!('childNodes' in node)) continue
    const tag = node.nodeName
    if (tag === 'br') { breaks = Math.min(breaks + 1, 2); continue }
    if (tag === 'img') {
      pictured = true
      continue
    }
    const gap = FAR.has(tag) || (LISTS.has(tag) && !inList) ? 2 : NEAR.has(tag) || LISTS.has(tag) ? 1 : 0
    if (gap) {
      breaks = Math.max(breaks, gap)
      queue.push(() => { breaks = Math.max(breaks, gap) })
    }
    if (tag === 'td' || tag === 'th') space = true
    if (tag === 'li') {
      mark = '- '
      queue.push(() => { mark = '' })
    } else if (LISTS.has(tag)) {
      inList++
      queue.push(() => { inList-- })
    } else if (tag === 'code') {
      inCode++
      queue.push(() => { inCode-- })
    } else if (tag === 'pre') {
      inPre++
      queue.push(() => { inPre--; codeLines = 0 })
    } else if (tag === 'a' && !link) {
      const a = node as Tree.Element
      const href = a.attrs.find((x) => x.name === 'href')?.value
      const page = webUrl(href)?.href
      if (href && page) {
        const words = textOf(a).trim()
        const typed = webUrl(words) ? words : `http://${words}`
        const own = webUrl(typed)?.href === page
        const found: LinkSpan = link = { start: -1, end: -1, uri: new URL(href).href, own, member: isMention(a, page) }
        pictured = false
        queue.push(() => {
          link = null
          found.end = text.length
          if (found.start < 0) found.start = found.end
          // Without words or a picture there is nothing to click on.
          if (found.start < found.end || pictured) links.push(found)
        })
        // `www.a.example` alone is no link on Mastodon.
        if (own && typed !== words && network === 'mastodon') { queue.push(() => put(typed)); continue }
      }
    }
    for (let i = node.childNodes.length - 1; i >= 0; i--) queue.push(node.childNodes[i])
  }
  return { text, links, code }
}

// Bold and italic as markdown writes them: the signs right at the words, and nothing around whole blocks, where they would be
// read as signs. The HTML is the sanitizer's, so every tag has its end.
const BLOCKS = /<(?:p|div|ul|ol|li|h[1-6]|blockquote|pre|table|br|hr)\b/i
const marked = (html: string): string => ([[/<(strong|b)>([^]*?)<\/\1>/gi, '**'], [/<(em|i)>([^]*?)<\/\1>/gi, '*']] as const).reduce((all, [tag, sign]) =>
  all.replace(tag, (whole, _, inner: string) => {
    const words = inner.trim(), at = inner.indexOf(words)
    return words && !BLOCKS.test(words) ? `${inner.slice(0, at)}${sign}${words}${sign}${inner.slice(at + words.length)}` : whole
  }), html)

// HTML that a member wrote elsewhere, as a post here says it: its words in their paragraphs and lists, with its links, bold and italic.
export function markdownOf(html: string): string {
  const { text, links } = walk(marked(sanitize(html)), 'bluesky') // 'bluesky': an address stays as it was typed
  const plain = (words: string): string => words.replace(/<(?=[a-z/!?])/gi, '\\<') // words about HTML are no HTML
  let out = '', from = 0
  for (const { start, end, uri, own } of links) {
    if (own || start === end) continue
    out += `${plain(text.slice(from, start))}[${plain(text.slice(start, end)).replace(/[[\]]/g, '\\$&')}](${uri.replace(/[()]/g, (p) => (p === '(' ? '%28' : '%29'))})`
    from = end
  }
  return out + plain(text.slice(from))
}

// Whether a place is inside one of the spans. Ask from left to right.
function inside(spans: Span[]): (i: number) => boolean {
  let next = 0
  return (i) => {
    while (next < spans.length && spans[next].end <= i) next++
    return next < spans.length && spans[next].start <= i
  }
}

// Spans that overlap become one.
function merged(spans: Span[]): Span[] {
  const all: Span[] = []
  for (const { start, end } of spans.sort((a, b) => a.start - b.start)) {
    const last = all.at(-1)
    if (last && start < last.end) last.end = Math.max(last.end, end)
    else if (start < end) all.push({ start, end })
  }
  return all
}

// The addresses that stand below a text on Mastodon: those of the links read so far that
// nobody can see in it.
function hiddenAddresses(links: LinkSpan[], addresses: Span[], text: string, answers: string | null): { list: Set<string>; readTo(end: number): void } {
  const list = new Set<string>(), seen = new Set<string>(answers ? [answers] : [])
  const show = (uri: string): void => { seen.add(uri); list.delete(uri) }
  let link = 0, address = 0
  return {
    list,
    readTo(end) {
      for (; address < addresses.length && addresses[address].end <= end; address++) {
        const typed = text.slice(addresses[address].start, addresses[address].end)
        if (webUrl(typed)) show(new URL(typed).href)
      }
      for (; link < links.length && links[link].end <= end; link++) {
        const { uri, own, member } = links[link]
        if (own) show(uri)
        else if (!member && !seen.has(uri)) list.add(uri)
      }
    },
  }
}

// Host and beginning of the path, as Bluesky's own app shows an address.
function short(address: string): string {
  const u = new URL(address)
  const whole = u.host.replace(/^www\./, '') + (u.pathname === '/' ? '' : u.pathname) + u.search
  const max = Math.min(u.host.replace(/^www\./, '').length + 14, 60)
  return whole.length > max + 1 ? `${whole.slice(0, max)}…` : whole
}

export function copyText(html: string, network: Network, { url, limit, linkBack, answers: asked }: CopyOptions): CopyText {
  const onMastodon = network === 'mastodon'
  const answers = asked !== null && webUrl(asked) ? new URL(asked).href : null
  const { text, links, code } = walk(html, network)

  const addresses: Counted[] = [...text.matchAll(ADDRESS)].map((m) => ({ start: m.index, end: m.index + trimEnd(m[0], NO_ADDRESS_END).length, cost: MASTODON_ADDRESS }))
  const inAddress = inside(addresses)
  const names: Counted[] = [] // with a server
  const bare = new Set<number>()
  for (const { index, 0: whole, 1: name, 2: server } of text.matchAll(NAME)) {
    if (inAddress(index)) continue
    if (server) names.push({ start: index, end: index + whole.length, cost: name.length + 1 })
    else if (onMastodon) bare.add(index) // in code too: Mastodon does not know code
  }
  const counted = onMastodon ? [...addresses, ...names].sort((a, b) => a.start - b.start) : []
  const whole = merged([...links, ...addresses, ...names])

  const shown = (address: string): string => (onMastodon ? address : short(address))
  const size = (address: string): number => (onMastodon ? MASTODON_ADDRESS : graphemes(shown(address)))
  const headSize = answers ? size(answers) : 0, backSize = size(url)
  const headBytes = answers ? bytes(shown(answers)) : 0, backBytes = bytes(shown(url))
  // Whether a text of this size fits with all that goes around it.
  const fits = (used: number, usedBytes: number, hidden: number, back: boolean): boolean => {
    const lines = hidden + (back ? 1 : 0)
    const between = 2 * (Number(headSize > 0) + Number(used > 0) + Number(lines > 0) - 1)
    const around = headSize + hidden * MASTODON_ADDRESS + (back ? backSize : 0) + Math.max(lines - 1, 0) + Math.max(between, 0)
    return used + around <= limit
      && (onMastodon || usedBytes + headBytes + (back ? backBytes : 0) + Math.max(between, 0) <= BLUESKY_BYTES)
  }

  // Reads until nothing more can fit and notes the last places where the text may end.
  const hidden = hiddenAddresses(links, addresses, text, answers)
  const inWhole = inside(whole)
  const endsAddress = new Set(addresses.map((a) => a.end))
  let used = 0, usedBytes = 0, afterWord = 0, anywhere = 0, next = 0, paid = -1, wholeAt = 0
  let over = false
  for (const { segment, index } of segmenter.segment(text)) {
    if (used > limit || (!onMastodon && usedBytes > BLUESKY_BYTES)) { over = true; break }
    // At the first sign of a link the text may still end before it.
    while (wholeAt < whole.length && whole[wholeAt].start < index) wholeAt++
    if (index > 0 && (whole[wholeAt]?.start === index || !inWhole(index))) {
      hidden.readTo(index)
      if (fits(used + (endsAddress.has(index) ? 2 : 1), usedBytes + 4, hidden.list.size, true)) {
        anywhere = index
        if (/^\s/.test(segment)) afterWord = index
      }
    }
    while (next < counted.length && counted[next].end <= index) next++
    if (next < counted.length && counted[next].start <= index) {
      if (paid !== next) used += counted[next].cost
      paid = next
    } else used += bare.has(index) ? 2 : 1
    usedBytes += bytes(segment)
  }
  let end = text.length, cut = false
  if (!over) hidden.readTo(end)
  if (over || !fits(used, usedBytes, hidden.list.size, linkBack)) {
    cut = true
    // A last word of more than half of the text, or a language without spaces, is cut inside.
    end = afterWord > anywhere / 2 ? afterWord : anywhere
    const lastWhole = whole.filter((s) => s.end <= end).at(-1)?.end ?? 0
    while (end > lastWhole && /[\s,;:.–—-]/.test(text[end - 1])) end--
  }

  let body = text.slice(0, end)
  if (bare.size) {
    let done = 0, signed = ''
    for (const at of bare) {
      if (at >= end) break
      signed += body.slice(done, at + 1) + JOINER
      done = at + 1
    }
    body = signed + body.slice(done)
  }
  // Right after an address the … would become a part of it.
  if (cut && end > 0) body += endsAddress.has(end) ? ' …' : '…'

  const below: string[] = []
  if (onMastodon) {
    const kept = hiddenAddresses(links, addresses, text, answers)
    kept.readTo(end)
    below.push(...kept.list)
  }
  const back = linkBack || cut
  if (back) below.push(shown(url))
  const head = answers ? shown(answers) : ''
  const out = [head, body, below.join('\n')].filter(Boolean).join('\n\n')
  if (onMastodon) return { text: out, links: [], tags: [] }

  // Places in the text, from left to right, as bytes of what is sent.
  const placed = <T extends Span>(spans: T[]): (Omit<T, 'start' | 'end'> & { byteStart: number; byteEnd: number })[] => {
    let from = 0, at = head && body ? bytes(head) + 2 : 0
    const byteAt = (i: number): number => {
      at += bytes(text.slice(from, i))
      from = i
      return at
    }
    return spans.filter((s) => s.start < s.end && s.end <= end).map(({ start, end: e, ...rest }) => ({ byteStart: byteAt(start), byteEnd: byteAt(e), ...rest }))
  }
  const facets: LinkFacet[] = placed(links.map(({ start, end: e, uri }) => ({ start, end: e, uri })))
  if (answers) facets.unshift({ byteStart: 0, byteEnd: bytes(head), uri: answers })
  if (back) facets.push({ byteStart: bytes(out) - backBytes, byteEnd: bytes(out), uri: url })
  const taken = inside(merged([...whole, ...code]))
  const tags = [...text.matchAll(TAG)].filter((m) => !taken(m.index) && m[1].length <= MAX_TAG && /[^\p{N}_]/u.test(m[1]))
    .map((m) => ({ start: m.index, end: m.index + m[0].length, tag: m[1] }))
  return { text: out, links: facets, tags: placed(tags) }
}

// The page a card on Bluesky is about; null: the RSC post.
export function firstLink(html: string, publicUrl: string): string | null {
  const page = firstLinkNotOn(html, [siteOf(publicUrl)])
  // That one is for comparing and has lost its #.
  const link = page && linksIn(html, true).find((l) => webUrl(l.href)?.href === page)
  return link ? new URL(link.href).href : null
}
