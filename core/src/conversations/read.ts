// Reads the comments feed of a post on another RSC (told.ts writes it). Everything in it is a stranger's.
import { parseFeed } from 'feedsmith'
import { decodeEntities } from '@rsc/render/src/plaintext.ts'
import { short } from '../domain/profile.ts'
import { pictureAddress, siteOf, webUrl } from '../webmentions/rules.ts'
import type { Conversation, FarAnswer } from './store.ts'
import { withoutTexts } from './texts.ts'

const MAX = 200 // as many as a post shows of webmentions or of one network
const MAX_TEXT = 100_000

const attribute = (tag: string, name: string): string | null => {
  const v = new RegExp(`\\s${name}="([^"<>]*)"`).exec(tag)?.[1]
  return v ? decodeEntities(v) : null
}

// post: the address of the post the feed is of. Throws when it is no feed.
export function readConversation(doc: string, post: string): Conversation {
  const parsed = parseFeed(doc.charCodeAt(0) === 0xfeff ? doc.slice(1) : doc)
  if (parsed.format !== 'rss') throw new Error('not an RSS feed')
  const items = parsed.feed.items ?? [], marks = withoutTexts(doc).split(/<\/item\s*>/).slice(0, -1)
  if (marks.length !== items.length) throw new Error('the entries cannot be told apart')
  const answers: FarAnswer[] = [], replies: [string, string][] = [], known = new Set<string>()
  items.forEach((it, i) => {
    const address = webUrl(it.guid?.value ?? it.link)?.href, at = Date.parse(it.pubDate ?? '')
    if (!address || known.has(address) || known.size >= MAX) return
    known.add(address)
    const tag = /<rsc:author(?:\s[^<>]*)?>/.exec(marks[i])?.[0], answered = /<rsc:answers>([^<]*)<\/rsc:answers>/.exec(marks[i])?.[1], parent = webUrl(it.sourceNs?.inReplyTo?.value)?.href ?? null
    if (answered && webUrl(decodeEntities(answered))) replies.push([address, webUrl(decodeEntities(answered))!.href])
    const network = tag ? attribute(tag, 'network') : null, profile = tag ? webUrl(attribute(tag, 'url'))?.href ?? null : null
    answers.push({
      address, parent: parent === webUrl(post)?.href ? null : parent,
      name: short(it.source?.title ?? '', 200) ?? siteOf(address),
      network: network === 'mastodon' || network === 'bluesky' ? network : null, handle: tag ? short(attribute(tag, 'handle') ?? '', 300) : null, profile,
      picture: tag ? pictureAddress(attribute(tag, 'picture')) : null, feed: webUrl(it.source?.url)?.href ?? null,
      content: (it.description ?? '').slice(0, MAX_TEXT), publishedAt: new Date(Number.isNaN(at) ? 0 : at).toISOString(),
    })
  })
  return { answers, replies }
}
