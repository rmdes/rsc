// Which page a post points to, and whether a card says more than the post (spec
// 2026-12-30-link-cards §1). No network, no database. It runs over what strangers' feeds
// say, in the main thread: every pattern here must stay linear.
import { picturesIn } from '../domain/html-pictures.ts'
import { kindOf } from '@rsc/render/src/enclosure.ts'
import { decodeEntities, plaintext } from '@rsc/render/src/plaintext.ts'
import { renderPostHtml, sanitize } from '@rsc/render/src/render.ts'
import type { LogicalItemDto } from '../logical/types.ts'
import { siteOf, webUrl } from '../webmentions/rules.ts'
import { linksIn } from '../webmentions/send.ts'

export type LinkKind = 'own' | 'link'
export interface Pick { kind: LinkKind; asked: string }

// ponytail: a link or picture past this much of a stranger's HTML is not seen.
const ENOUGH = 50_000
const FILE = /\.(?:jpe?g|png|gif|webp|avif|svg|bmp|mp3|m4a|ogg|oga|opus|wav|flac|mp4|m4v|webm|mov|avi|mkv|pdf|epub|zip|gz|tgz|rar|7z|dmg|exe)$/i
// A picture at most 32px, or not shown: counting pixels, emoji.
const SMALL = /[\s"';](?:(?:width|height)\s*(?:=\s*(?:["']\s*)?(?:[0-2]?\d|3[0-2])(?:\.\d+)?(?:px)?\s*(?=["'\s/>])|:\s*(?:(?:[0-2]?\d|3[0-2])(?:\.\d+)?px|[0-2](?:\.\d+)?em|0)\s*(?=[;"'!\s]))|display\s*:\s*none)/i

// The `&` of `?a=1&amp;width=20` must not read as the start of an attribute.
const isSmall = (img: string): boolean => SMALL.test(img.replace(/&[#a-z0-9]+;/gi, '&'))

// The address as a card would ask for it; null: not what a post is about.
function elsewhere(href: string, text: string, notOn: (string | null)[]): string | null {
  const u = webUrl(href)
  // `@…` and `#…` are names and tags; a path of only /@name is a person too.
  if (!u || /^[\p{Cf}\s]*[@#]/u.test(text) || /^\/@[^/]+\/?$/.test(u.pathname)) return null
  return FILE.test(u.pathname) || notOn.includes(siteOf(u.href)) ? null : u.href
}

export function firstLink(html: string, notOn: (string | null)[]): string | null {
  for (const { href, text } of linksIn(html, true)) {
    const found = elsewhere(href, text, notOn)
    if (found) return found
  }
  return null
}

// Without these characters at its end. A loop: `[…]+$` is quadratic on a long run of them.
function trimEnd(s: string, marks: string): string {
  let end = s.length
  while (end && marks.includes(s[end - 1])) end--
  return s.slice(0, end)
}

// The words of a picture and the target of a picture or link, with a title or without. Both
// may hold a pair of brackets, as Wikipedia's addresses do.
const ALT = String.raw`[^\[\]]*(?:\[[^\[\]]*\][^\[\]]*)?`
const TARGET = String.raw`\((?:<[^<>\n]*>|[^\s()]*(?:\([^\s()]*\)[^\s()]*)?)(?:\s+(?:"[^"]*"|'[^']*'|\([^()]*\)))?\s*\)`
const MD_PICTURE = new RegExp(String.raw`!\[${ALT}\]\(|<img\b`, 'i')
// A picture (passed over), a bracketed link, or a bare address.
const URL_TEXT = String.raw`https?:\/\/(?:[^\s<>()\[\]"'\x60]|\([^\s<>()]*\))+`
const MD_LINK = new RegExp(String.raw`!\[${ALT}\]${TARGET}|\[([^\[\]]*)\]\(\s*<?(${URL_TEXT})|(${URL_TEXT})`, 'gi')

// \_ and &amp; in an address are how markdown writes _ and &.
const unescaped = (address: string): string => decodeEntities(address.replace(/\\([!-/:-@[-`{-~])/g, '$1'))

// The first link of markdown that is never rendered.
// ponytail: an address in a code block counts too.
function firstMarkdownLink(markdown: string, notOn: (string | null)[]): string | null {
  for (const [, label, target, address] of markdown.matchAll(MD_LINK)) {
    const href = target ? unescaped(target) : address && trimEnd(unescaped(address), '.,;:!?*_~')
    if (!href || (label !== undefined && /^[\p{Cf}\s]*$/u.test(label))) continue
    const found = elsewhere(href, label ?? '', notOn)
    if (found) return found
  }
  return null
}

const MARKS = new RegExp(String.raw`!?\[|\]${TARGET}|\]|[*_\x60~]|^[ \t]*(?:#+|>)`, 'gm')
// The words of markdown, near enough to count and to compare.
const words = (markdown: string): string => plaintext(markdown.replace(MARKS, ''))

const siteOrNull = (address: string | null): string | null => (address ? siteOf(address) || null : null)

export function pickPage(item: LogicalItemDto, publicUrl: string | null): Pick | null {
  const local = item.origin === 'local', us = siteOrNull(publicUrl)
  if (local && !item.parentLogicalItemId && item.replyAddress) return null // the page it answers is its card
  const raw = (item.content ?? '').slice(0, ENOUGH)
  const markdown = (item.contentMarkdown ?? '').slice(0, ENOUGH) // shown instead of `content` when there
  if (item.title) {
    const own = webUrl(item.permalink)?.href
    if (local || !own || siteOf(own) === us) return null
    const pictured = (raw.match(/<img\b[^<>]*>/gi) ?? []).some((img) => !isSmall(img))
      || MD_PICTURE.test(markdown)
      || item.enclosures.some((e) => ['image', 'video'].includes(kindOf(e.mimeType, e.url)))
    return pictured ? null : { kind: 'own', asked: own }
  }
  const notOn = [us, local ? null : siteOrNull(item.permalink)]
  // A stranger's markdown is never rendered here: it can take a second.
  const asked = !local && !raw && markdown ? firstMarkdownLink(markdown, notOn)
    : firstLink(local ? renderPostHtml({ content: item.content ?? '', source: 'local' }) : sanitize(raw), notOn)
  if (asked !== null) return { kind: 'link', asked }
  // Nothing to see at all, as a bookmark or a like whose feed names only its address: its page.
  const own = local || item.enclosures.length > 0 || picturesIn(raw).size > 0 || plaintext(raw).trim() || words(markdown).trim() ? undefined : webUrl(item.permalink)?.href
  return own && siteOf(own) !== us ? { kind: 'link', asked: own } : null
}

// The words alone, to compare: no spacing (tags leave it uneven), one spelling for quotes and
// dashes (WordPress curls them in one place only), no case, no mark of a cut or end.
const bare = (s: string): string => trimEnd(s.replace(/\s+/g, '').replace(/…/g, '...').replace(/[‘’′]/g, "'")
  .replace(/[“”]/g, '"').replace(/[–—]/g, '-').toLowerCase().replace(/\[\.\.\.\]$/, ''), '.,;:!?-')

// What the page says of itself; `picture`: whether it has one.
export interface Said { title: string | null; summary: string | null; picture: boolean }

// Null: nothing to show. The post says its title itself, and words it has are not said again.
export function worthShowing(kind: LinkKind, item: LogicalItemDto, page: Said): { title: string | null; summary: string | null } | null {
  const post = [
    plaintext(sanitize((item.content ?? '').slice(0, ENOUGH))), // sanitize decodes every entity
    words((item.contentMarkdown ?? '').slice(0, ENOUGH)),
    item.title ?? '',
  ].map(bare)
  const said = page.summary && bare(page.summary).slice(0, 60)
  const summary = said && !post.some((text) => text.includes(said)) ? page.summary : null
  const title = kind === 'own' ? null : page.title
  return title || summary || page.picture ? { title, summary } : null
}
