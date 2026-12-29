import { plaintext } from './plaintext.ts'

// What a post or a person says about itself outside RSC. web writes the preview tags
// from this and core draws the card from it, so the two cannot disagree.

export const DEFAULT_SITE_NAME = 'RSC'

export interface CardInput {
  title: string | null
  author: string
  html: string // sanitized (renderPostHtml)
  enclosures?: { url: string; mimeType: string | null }[]
  siteName: string
}
export interface CardText {
  headline: string // for <title>
  ogTitle: string
  description: string
  body: string // the large text on the card
  photo: string | null
  drawable: boolean
}
export interface NameCard { body: string; drawable: boolean }

export function cut(text: string, max: number): string {
  const chars = [...text]
  if (chars.length <= max) return text
  const head = chars.slice(0, max - 1).join('')
  const space = head.lastIndexOf(' ')
  return (space > head.length / 2 ? head.slice(0, space) : head).replace(/[\s,;:.–—-]+$/, '') + '…'
}

// The bundled fonts cover Latin and emoji. Common/Inherited hold digits, punctuation,
// symbols, emoji and combining marks. ponytail: a rare symbol the fonts lack still
// passes and draws as a box; check the fonts' own coverage if that is ever seen.
const DRAWABLE = /^[\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]*$/u
const drawable = (...strings: string[]): boolean => strings.every((s) => DRAWABLE.test(s))

function photoOf(html: string, enclosures: CardInput['enclosures'] = []): string | null {
  const isImage = (e: { url: string; mimeType: string | null }): boolean =>
    e.mimeType ? e.mimeType.startsWith('image/') : /\.(png|jpe?g|gif|webp)(\?|$)/i.test(e.url)
  const attached = enclosures.find((e) => e.url.startsWith('https://') && isImage(e))
  if (attached) return attached.url
  // The sanitizer writes src="…" with & escaped, and nothing else inside an https URL.
  const src = /<img[^>]* src="(https:\/\/[^"]+)"/.exec(html)?.[1]
  return src ? src.replace(/&amp;/g, '&') : null
}

export function cardText({ title: rawTitle, author, html, enclosures, siteName }: CardInput): CardText {
  const title = rawTitle?.replace(/\s+/g, ' ').trim() || null
  const text = plaintext(html)
  const nothing = `Post by ${author}`
  const body = cut(title ?? (text || nothing), 300)
  return {
    headline: title ? cut(title, 200) : cut(text || nothing, 70),
    ogTitle: title ? cut(title, 200) : author,
    description: title ? (text ? cut(`${author}: ${text}`, 200) : `By ${author}`) : cut(text || nothing, 200),
    body,
    photo: photoOf(html, enclosures),
    drawable: drawable(body, author, siteName),
  }
}

export function nameCard({ name, line, siteName }: { name: string; line: string; siteName: string }): NameCard {
  return { body: cut(name, 300), drawable: drawable(name, line, siteName) }
}
