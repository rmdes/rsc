// What a post does with another page (likes, bookmarks, reposts, quotes or answers it), and what
// kind of post it is. The HTML is a stranger's and is read in the main thread: a tokenizer and a
// list of open tags instead of a tree, which some nestings make quadratic.
import { Tokenizer, TokenizerMode } from 'parse5'
import { kindOf } from '@rsc/render/src/enclosure.ts'
import { decodeEntities, plaintext } from '@rsc/render/src/plaintext.ts'
import { sanitize } from '@rsc/render/src/render.ts'
import { rsvpOf, type Rsvp } from '../domain/event.ts'
import { isSmall, picturesIn } from '../domain/html-pictures.ts'
import { isItsText, seen } from '../domain/profile.ts'
import { pageKey } from '../domain/same-page.ts'
import { ACTS, siteOf, webUrl } from '../webmentions/rules.ts'
import { keptQuery, type ReadTx, type WriteTx } from './database.ts'
import type { Does, EnclosureDto, LogicalItemDto, PostKind } from './types.ts'

// ponytail: a link past this much of a stranger's HTML is not seen, as in link-cards/pick.ts.
export const ENOUGH = 50_000

const CLASSES = new Map(ACTS.map(([name, does]) => [`u-${name}`, does]))
// An RSVP is a reply that also says whether one goes.
export const ACT_CLASS = Object.fromEntries([...ACTS, ['in-reply-to', 'rsvp']].map(([name, does]) => [does, `u-${name}`])) as Record<Does, string>
const MARKED = new RegExp(`\\bu-(?:${ACTS.map(([name]) => name).join('|')})\\b`)
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr'])
const SHOWS = new Set(['audio', 'img', 'video'])
const RAW = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes'])
const BLOCK = new Set(['address', 'article', 'aside', 'blockquote', 'br', 'dd', 'div', 'dl', 'dt', 'figcaption', 'figure', 'footer', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'li', 'main', 'nav', 'ol', 'p', 'pre', 'section', 'table', 'td', 'th', 'tr', 'ul'])
// What generators write before the link: "Liked", "In reply to a post by". Anything else, also
// before the verb, may be the author's own: "I really liked", "Never liked".
const LABEL = /^(?:liked|likes|favou?rited|bookmark(?:ed|s)?|saved|repost(?:ed|s)?|boosted|shared|rt|re|quot(?:ed|es|ing)|repl(?:ied|ies) to|in (?:reply|response) to)(?![\p{L}\p{N}])(?:\s+(?:a|the|this|post|page|note|article|by|from|on)(?![\p{L}\p{N}])){0,4}/iu
// Before the link of an RSVP: "Going to", "RSVPs yes to".
export const RSVP_LABEL = /^(?:\S+\s+)?(?:(?:not |might |is |am )?go(?:ing)?|interested(?: in (?:going|attending))?|attending|rsvp(?:s|’d|'d)?(?::?\s+(?:yes|no|maybe|interested))?|yes|no|maybe)(?:\s+(?:to|in|for|at))?$/iu
const NO_WORDS = /^[\p{P}\p{Cf}\s]*$/u // an emoji is one

// text: words between tags. end: which token closes this start tag, undefined if none does.
export interface Tok { tag: string | null; start: boolean; text: string; classes: string[]; href: string | undefined; value?: string; datetime?: string; from: number; to: number; end?: number }

export function tokensOf(html: string): Tok[] {
  const list: Tok[] = [], open: number[] = [], count = new Map<string, number>()
  // Only when such a tag is open, so that end tags of nothing cost nothing.
  const close = (tag: string, end: number): void => {
    if (!count.get(tag)) return
    for (let last = ''; last !== tag;) {
      const at = open.pop()!
      last = list[at].tag!
      list[at].end = end
      count.set(last, count.get(last)! - 1)
    }
  }
  const words = ({ chars, location }: { chars: string; location: { startOffset: number; endOffset: number } | null }): void => {
    if (!open.length || !RAW.has(list[open.at(-1)!].tag!)) list.push({ tag: null, start: false, text: chars, classes: [], href: undefined, from: location!.startOffset, to: location!.endOffset })
  }
  const tokenizer = new Tokenizer({ sourceCodeLocationInfo: true }, {
    onStartTag({ tagName: tag, attrs, location }) {
      if (tag === 'a') close(tag, list.length - 1) // one link cannot hold another
      const attr = (name: string): string | undefined => attrs.find((a) => a.name === name)?.value
      list.push({ tag, start: true, text: '', classes: attr('class')?.split(/\s+/) ?? [], href: attr('href'), value: attr('value'), datetime: attr('datetime'), from: location!.startOffset, to: location!.endOffset, ...(VOID.has(tag) && { end: list.length }) })
      if (VOID.has(tag)) return
      open.push(list.length - 1)
      count.set(tag, (count.get(tag) ?? 0) + 1)
      if (RAW.has(tag)) tokenizer.state = tag === 'script' ? TokenizerMode.SCRIPT_DATA : TokenizerMode.RAWTEXT
    },
    onEndTag({ tagName: tag, location }) {
      list.push({ tag, start: false, text: '', classes: [], href: undefined, from: location!.startOffset, to: location!.endOffset })
      close(tag, list.length - 1)
    },
    onCharacter: words, onWhitespaceCharacter: words, onNullCharacter() {}, onComment() {}, onDoctype() {}, onEof() {},
  })
  tokenizer.write(html, true)
  return list
}

// The words of the element that starts there.
export const textIn = (list: Tok[], at: number): string => list.slice(at, list[at].end ?? at + 2).map((t) => t.text).join('')

// For text and for the value of an attribute.
export const attr = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

// http(s) only and of a bounded length. As it is stored: with its #.
const addressOf = (href: string | undefined): string | null => (webUrl(href) ? new URL(href!).href : null)
const isItem = (t: Tok): boolean => t.classes.some((c) => c.startsWith('h-'))

// The address of a marked h-cite: its u-url, else its first link. Its author's is another item's.
function citedIn(list: Tok[], at: number): string | null {
  let first: string | null = null
  for (let i = at + 1; i < (list[at].end ?? list.length); i++) {
    if (!list[i].start) continue
    if (isItem(list[i])) { i = list[i].end ?? list.length; continue }
    const url = addressOf(list[i].href)
    if (url && list[i].classes.includes('u-url')) return url
    first ??= url
  }
  return first
}

// Whether one goes: the first p-rsvp of the post itself.
function answerIn(list: Tok[]): Rsvp | null {
  for (let i = 0; i < list.length; i++) {
    const t = list[i]
    if (!t.start) continue
    if (t.classes.includes('p-rsvp')) return rsvpOf(t.value ?? textIn(list, i))
    if (t.classes.includes('h-cite') || t.classes.includes('h-entry')) i = t.end ?? list.length // somebody else's
  }
  return null
}

interface Marked { at: number; does: Does | null; url: string }

// The first element that one of the classes marks; with `about`, the first link to that address.
function marked(list: Tok[], about?: string): Marked | null {
  const target = webUrl(about)?.href
  for (let i = 0; i < list.length; i++) {
    const t = list[i]
    if (!t.start) continue
    const does = t.classes.map((c) => CLASSES.get(c)).find(Boolean) ?? null
    if (target ? webUrl(t.href)?.href === target : does) {
      const url = addressOf(t.href) ?? (isItem(t) ? citedIn(list, i) : null)
      if (url) return { at: i, does, url }
    }
    // Somebody else's words.
    if (t.classes.includes('h-cite') || t.classes.includes('h-entry')) i = t.end ?? list.length
  }
  return null
}

export function findAct(content: string): { does: Does; url: string; answer: Rsvp | null } | null {
  if (!MARKED.test(content)) return null
  const list = tokensOf(content.slice(0, ENOUGH)), found = marked(list)
  const answer = found?.does === 'reply' ? answerIn(list) : null
  return found && { does: answer ? 'rsvp' : found.does!, url: found.url, answer }
}

// Whether a text is only the address, perhaps shortened.
const isAddress = (text: string, url: string): boolean =>
  /^\S+$/.test(text) && text.replace(/^https?:\/\//i, '').replace(/^www\./i, '').toLowerCase().startsWith(siteOf(url))

// From where to where the block goes that says only this; null if it may say more.
function blockOf(list: Tok[], { at, does, url }: Marked, html: string): [number, number] | null {
  const end = list[at].end
  if (end === undefined) return null
  // Without a mark, a sentence with a link under it is the author's.
  const inside = list.slice(at, end)
  if (!does && (inside.some((t) => t.start && SHOWS.has(t.tag!)) || !isAddress(inside.map((t) => t.text).join('').trim(), url))) return null
  if (BLOCK.has(list[at].tag!)) return [list[at].from, list[end].to]
  let i = at - 1, j = end + 1, before = '', after = '', more = false
  const take = (t: Tok): string => {
    more ||= t.tag !== null && t.start && SHOWS.has(t.tag) && !isSmall(html.slice(t.from, t.to))
    return t.text
  }
  for (; i >= 0 && !BLOCK.has(list[i].tag!); i--) before = take(list[i]) + before
  for (; j < list.length && !BLOCK.has(list[j].tag!); j++) after += take(list[j])
  if (more || before.length > 200 || !NO_WORDS.test(after)) return null
  if (!NO_WORDS.test(before.trim().replace(LABEL, '')) && !(does === 'reply' && RSVP_LABEL.test(before.trim()) && answerIn(list))) return null
  if (list[i]?.end === j && list[i].start) return [list[i].from, list[j].to]
  return [list[i]?.to ?? 0, list[j]?.from ?? html.length]
}

const hasPicture = (text: string): boolean =>
  picturesIn(text.slice(0, ENOUGH).replace(/<img\b[^<>]*>/gi, (img) => (isSmall(img) ? '' : img))).size > 0
const showsAnything = (html: string): boolean => html.length > ENOUGH || hasPicture(html) || plaintext(sanitize(html)) !== ''

// The words of its own: without the block that only says what it does, which stands above them
// anyway. '' if nothing is left.
export function withoutAct(content: string, about: string): string {
  const html = content.slice(0, ENOUGH), list = tokensOf(html)
  const found = (MARKED.test(html) ? marked(list) : null) ?? marked(list, about)
  const block = found && blockOf(list, found, html)
  // At the end of what was read, a block may go on.
  if (!block || (block[1] === html.length && content.length > ENOUGH)) return showsAnything(content) ? content : ''
  const rest = (content.slice(0, block[0]) + content.slice(block[1])).replace(/^(?:\s|<br\s*\/?>)+/i, '')
  return showsAnything(rest) ? rest : ''
}

const letters = (s: string): string => s.replace(/[\p{P}\p{M}\p{Cf}\s]+/gu, '').toLowerCase()

export function hasWords(p: Pick<LogicalItemDto, 'title' | 'content' | 'contentMarkdown' | 'enclosures'>, about: string): boolean {
  const content = p.content ?? ''
  if (p.enclosures.some((e) => kindOf(e.mimeType, e.url) !== 'file')) return true
  if (withoutAct(content, about) !== '' || (!content.trim() && p.contentMarkdown?.trim())) return true
  const title = decodeEntities(p.title ?? '').trim().replace(LABEL, '').replace(/^[\s:]+/, '')
  return !isAddress(title, about) && !letters(plaintext(content)).includes(letters(title))
}

// Whether a title is no headline: it repeats the text, or how it starts.
export function titleRepeats(title: string, content: string | null): boolean {
  const mine = seen(title)
  return isItsText(mine, seen(plaintext((content ?? '').slice(0, 20_000)).slice(0, mine.length + 100)))
}

export const isReply = (item: Pick<LogicalItemDto, 'parentLogicalItemId' | 'inReplyToRef'>): boolean => item.parentLogicalItemId !== null || item.inReplyToRef !== null

// The one place that decides the kind of a post.
export function postKindOf(item: Pick<LogicalItemDto, 'parentLogicalItemId' | 'inReplyToRef' | 'act' | 'event' | 'title' | 'titleIsText' | 'content' | 'contentMarkdown' | 'enclosures'>): PostKind {
  if (isReply(item)) return 'reply'
  if (item.act) return item.act.does
  if (item.event) return 'event'
  const attached = new Set(item.enclosures.map((e) => kindOf(e.mimeType, e.url)))
  if (attached.has('video')) return 'video'
  if (attached.has('audio')) return 'recording'
  // News feeds attach a picture to nearly every article: only without a headline is it a photo.
  if (item.title && !item.titleIsText) return 'article'
  return attached.has('image') || hasPicture(item.contentMarkdown ?? item.content ?? '') ? 'photo' : 'note'
}

// ---- what is stored -------------------------------------------------------------------

export interface StoredAct { does: Does; about: string; words: boolean; answer?: Rsvp | null }

// Acts of one page share it, however they spell the address. With its #: scripting.com has one
// page a day, and each note on it is a post of its own.
export const aboutKey = (url: string): string => (pageKey(url) ?? url) + (URL.canParse(url) ? new URL(url).hash : '')

// A like, repost, bookmark or RSVP without words of its own: nothing to answer or to edit.
export const isBare = (act: Pick<StoredAct, 'does' | 'words'>): boolean => !act.words && ['like', 'repost', 'bookmark', 'rsvp'].includes(act.does)
// Of those, the ones kept out of public timelines (bareLike in item-visible.ts).
export const isBareLike = (act: Pick<StoredAct, 'does' | 'words'> | null | undefined): boolean => !!act && isBare(act) && act.does !== 'repost'

export function storedAct(tx: ReadTx, itemId: string): (StoredAct & { byFeed: boolean }) | undefined {
  const r = keptQuery(tx, `SELECT a.does, a.about, a.words, n.answer, a.by_feed AS byFeed FROM item_acts a LEFT JOIN item_answers n ON n.logical_item_id = a.logical_item_id AND a.does = 'rsvp' WHERE a.logical_item_id = ?`).get(itemId) as { does: Does; about: string; words: number; answer: Rsvp | null; byFeed: number } | undefined
  return r && { ...r, words: r.words === 1, byFeed: r.byFeed === 1 }
}

// What the feed says goes before what the page says.
export function saveAct(tx: WriteTx, itemId: string, { answer, ...act }: StoredAct, byFeed: boolean): void {
  const { changes } = keptQuery(tx,
    `INSERT INTO item_acts (logical_item_id, does, about, about_key, words, by_feed) VALUES (@itemId, @does, @about, @key, @words, @byFeed)
     ON CONFLICT (logical_item_id) DO UPDATE SET does = excluded.does, about = excluded.about, about_key = excluded.about_key, words = excluded.words, by_feed = excluded.by_feed
     WHERE excluded.by_feed = 1 OR by_feed = 0`,
  ).run({ itemId, ...act, key: aboutKey(act.about), words: Number(act.words), byFeed: Number(byFeed) })
  if (changes && answer) keptQuery(tx, `INSERT INTO item_answers (logical_item_id, answer) VALUES (?, ?) ON CONFLICT DO UPDATE SET answer = excluded.answer`).run(itemId, answer)
}

export function dropAct(tx: WriteTx, itemId: string): void {
  keptQuery(tx, `DELETE FROM item_acts WHERE logical_item_id = ?`).run(itemId)
}

// Of a post written here that is deleted: its removal notice still needs to know what it was.
export function forgetAbout(tx: WriteTx, itemId: string): void {
  tx.prepare(`UPDATE item_acts SET about = '', about_key = '' WHERE logical_item_id = ?`).run(itemId)
}

// Brings the act in line with the copy that is shown. Returns whether it is about another page now.
export function followShown(tx: WriteTx, itemId: string, deliveryId: string): boolean {
  const v = keptQuery(tx,
    `SELECT v.canonical_material AS material, v.normalized_json AS normalized FROM presentation_entries_v2 p JOIN observation_versions_v2 v ON v.id = p.observation_version_id
     WHERE p.delivery_id = ? ORDER BY p.sequence DESC LIMIT 1`,
  ).get(deliveryId) as { material: Buffer; normalized: string } | undefined
  if (!v) return false
  const { title, content, inReplyTo } = JSON.parse(v.material.toString('utf8')) as { title: string | null; content: string | null; inReplyTo: string | null }
  const had = storedAct(tx, itemId)
  const said = inReplyTo ? null : findAct(content ?? '')
  const about = said?.url ?? (had && !had.byFeed && !inReplyTo ? had.about : undefined)
  if (about === undefined) {
    if (had) dropAct(tx, itemId)
    return had !== undefined
  }
  const { contentMarkdown = null, enclosures = [] } = JSON.parse(v.normalized) as { contentMarkdown?: string | null; enclosures?: EnclosureDto[] }
  saveAct(tx, itemId, { does: said?.does ?? had!.does, about, words: hasWords({ title, content, contentMarkdown, enclosures }, about), answer: said ? said.answer : had!.answer }, said !== null)
  return about !== had?.about
}

// For migration 45: 1 or 0, or null for a post that gets no act. Nothing stored may stop the start.
export function storedWords(material: string, normalized: string, about: string): number | null {
  try {
    const { title = null, content = null, inReplyTo } = JSON.parse(material) as Record<string, string | null>
    if (inReplyTo || !webUrl(about) || [title, content].some((v) => v !== null && typeof v !== 'string')) return null
    const { contentMarkdown = null, enclosures = [] } = JSON.parse(normalized) as { contentMarkdown?: string | null; enclosures?: EnclosureDto[] }
    return Number(hasWords({ title, content, contentMarkdown, enclosures }, about))
  } catch {
    return null
  }
}
