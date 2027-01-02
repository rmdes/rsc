// Reads the comments feed of a post on another RSC (told.ts writes it). Everything in it is a stranger's.
import { parseFeed } from 'feedsmith'
import { decodeEntities } from '@rsc/render/src/plaintext.ts'
import { short } from '../domain/profile.ts'
import { bridged } from '../webmentions/bridged.ts'
import { pictureAddress, siteOf, webUrl } from '../webmentions/rules.ts'
import type { Conversation, FarAnswer } from './store.ts'
import { withoutTexts } from './texts.ts'

const MAX = 200 // as many as a post shows of webmentions or of one network; posts of that site, which come by its feeds, do not count
const MAX_TEXT = 100_000

const attribute = (tag: string, name: string): string | null => {
  const v = new RegExp(`\\s${name}="([^"<>]*)"`).exec(tag)?.[1]
  return v ? decodeEntities(v) : null
}

// With its #: some sites have many posts on one page.
const addressOf = (...given: unknown[]): string | null => {
  const v = given.find((g) => webUrl(g) !== null)
  return typeof v === 'string' ? new URL(v).href : null
}

// That somebody is on a network only where the address is of that network, or of a bridge to it. Mastodon is on many hosts: there the page of
// the person is on the same one.
function networkOf(said: string | null, address: string, profile: string | null): FarAnswer['network'] {
  const host = siteOf(address), bridge = bridged(address)?.network
  if (bridge) return bridge
  return said === 'bluesky' && host === 'bsky.app' ? 'bluesky' : said === 'mastodon' && profile !== null && siteOf(profile) === host ? 'mastodon' : null
}

// post: the address of the post the feed is of. Throws when it is no feed.
export function readConversation(doc: string, post: string): Conversation {
  const parsed = parseFeed(doc.charCodeAt(0) === 0xfeff ? doc.slice(1) : doc)
  if (parsed.format !== 'rss') throw new Error('not an RSS feed')
  const items = parsed.feed.items ?? [], marks = withoutTexts(doc).split(/<\/item\s*>/).slice(0, -1)
  if (marks.length !== items.length) throw new Error('the entries cannot be told apart')
  const answers: FarAnswer[] = [], replies: [string, string][] = [], known = new Set<string>(), { origin } = new URL(post)
  items.forEach((it, i) => {
    const address = addressOf(it.guid?.value, it.link), at = Date.parse(it.pubDate ?? '')
    if (!address) return
    const tag = /<rsc:author(?:\s[^<>]*)?>/.exec(marks[i])?.[0], answered = /<rsc:answers>([^<]*)<\/rsc:answers>/.exec(marks[i])?.[1], parent = addressOf(it.sourceNs?.inReplyTo?.value), to = answered ? addressOf(decodeEntities(answered)) : null
    if (new URL(address).origin === origin) return void (to && replies.push([address, to]))
    if (known.has(address) || known.size >= MAX) return
    known.add(address)
    const profile = tag ? webUrl(attribute(tag, 'url'))?.href ?? null : null
    answers.push({
      address, parent: parent === new URL(post).href ? null : parent,
      name: short(it.source?.title ?? '', 200) ?? siteOf(address),
      network: tag ? networkOf(attribute(tag, 'network'), address, profile) : null, handle: tag ? short(attribute(tag, 'handle') ?? '', 300) : null, profile,
      picture: tag ? pictureAddress(attribute(tag, 'picture')) : null, feed: webUrl(it.source?.url)?.href ?? null,
      content: (it.description ?? '').slice(0, MAX_TEXT), publishedAt: new Date(Number.isNaN(at) ? 0 : at).toISOString(),
    })
  })
  return { answers, replies }
}
