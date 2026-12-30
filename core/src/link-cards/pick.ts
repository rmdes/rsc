// Which page a post points to, and whether a card says more than the post (spec
// 2026-12-30-link-cards §1). No network, no database. It runs over what strangers' feeds
// say, in the main thread: every pattern here must stay linear.
import { plaintext } from '@rsc/render/src/plaintext.ts'
import { renderPostHtml, sanitize } from '@rsc/render/src/render.ts'
import type { LogicalItemDto } from '../logical/types.ts'
import { siteOf, webUrl } from '../webmentions/rules.ts'
import { linksIn } from '../webmentions/send.ts'

export type LinkKind = 'own' | 'link'
export interface Pick { kind: LinkKind; asked: string }

const SHORT = 500
// ponytail: a link or picture past this much of a stranger's HTML is not seen.
const ENOUGH = 50_000
const FILE = /\.(?:jpe?g|png|gif|webp|avif|svg|bmp|mp3|m4a|ogg|oga|opus|wav|flac|mp4|m4v|webm|mov|avi|mkv|pdf|epub|zip|gz|tgz|rar|7z|dmg|exe)$/i
// An attribute or style that makes a picture at most 32px: counting pixels, emoji.
const SMALL = /[\s"';](?:width|height)\s*(?:=\s*(?:["']\s*)?(?:[0-2]?\d|3[0-2])(?:px)?\s*(?=["'\s/>])|:\s*(?:(?:[0-2]?\d|3[0-2])(?:\.\d+)?px|[0-2](?:\.\d+)?em)\s*(?=[;"'!\s]))/i

// The `&` of `?a=1&amp;width=20` must not read as the start of an attribute.
const isSmall = (img: string): boolean => SMALL.test(img.replace(/&[#a-z0-9]+;/gi, '&'))

export function firstLink(html: string, notOn: (string | null)[]): string | null {
  for (const { href, text } of linksIn(html, true)) {
    const u = webUrl(href)
    if (!u || /^[@#]/.test(text) || FILE.test(u.pathname) || notOn.includes(siteOf(u.href))) continue
    return u.href
  }
  return null
}

const siteOrNull = (address: string | null): string | null => (address ? siteOf(address) || null : null)

export function pickPage(item: LogicalItemDto, publicUrl: string | null): Pick | null {
  const local = item.origin === 'local', us = siteOrNull(publicUrl)
  if (local && !item.parentLogicalItemId && item.replyAddress) return null // the page it answers is its card
  const raw = (item.content ?? '').slice(0, ENOUGH)
  if (item.title) {
    const own = webUrl(item.permalink)?.href
    if (local || !own || siteOf(own) === us) return null
    const pictured = (raw.match(/<img\b[^<>]*>/gi) ?? []).some((img) => !isSmall(img))
      || item.enclosures.some((e) => /^(?:image|video)\//i.test(e.mimeType ?? ''))
    return pictured || plaintext(raw).length >= SHORT ? null : { kind: 'own', asked: own }
  }
  // A stranger's markdown is never rendered here: it can take a second.
  const html = local ? renderPostHtml({ content: item.content ?? '', source: 'local' }) : sanitize(raw)
  const asked = firstLink(html, [us, local ? null : siteOrNull(item.permalink)])
  return asked === null ? null : { kind: 'link', asked }
}

// The words alone, to compare: no spacing (tags leave it uneven), no mark of a cut, and
// plain quotes (WordPress curls them in one place only).
const bare = (s: string): string => s.replace(/\s+/g, '').replace(/(?:…|\.\.\.|\[…\]|\[\.\.\.\])$/, '')
  .replace(/[‘’]/g, "'").replace(/[“”]/g, '"')

// What the page says of itself; `picture`: whether it has one.
export interface Said { title: string | null; summary: string | null; picture: boolean }

// Null: the card would say nothing new.
export function worthShowing(kind: LinkKind, item: LogicalItemDto, page: Said): { title: string | null; summary: string | null } | null {
  if (kind === 'link') return page.title || page.summary ? { title: page.title, summary: page.summary } : null
  const text = bare(plaintext(sanitize((item.content ?? '').slice(0, ENOUGH)))) // sanitize decodes every entity
  const summary = page.summary && !text.startsWith(bare(page.summary)) ? page.summary : null
  return summary || page.picture ? { title: null, summary } : null
}
