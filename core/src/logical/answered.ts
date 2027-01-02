// Whom a post answers, and which post began the conversation: the same for a member, a feed, a website, Mastodon and Bluesky.
// Asked only for what is shown in a list, or for the post a page is of: a conversation shows it by its order.
import { farAnswered } from '../conversations/store.ts'
import { handleThere } from '@rsc/render/src/handle-there.ts'
import { shownSql } from '../networks/shown.ts'
import { siteOf, webUrl } from '../webmentions/rules.ts'
import { HIDDEN_BY_ADMIN, ITS_PICTURE } from '../webmentions/seen-by-feed.ts'
import { keptQuery, type ReadTx } from './database.ts'
import { gist, pageOf, remoteThreadRoot, sketch, type Gist } from './projector.ts'
import type { AnsweredDto, LogicalItemDto, SelectedAuthor, StartDto } from './types.ts'

type Who = Pick<AnsweredDto, 'name' | 'from' | 'handle' | 'site' | 'picture' | 'person'>
type Elsewhere = Who & { text: string; url: string | null; address: string | null }

// Somebody by the author of their post.
function whoOf(by: SelectedAuthor): Who {
  if (by.kind === 'local') return { name: by.displayName, from: null, handle: `@${by.handle}`, site: null, picture: by.avatar && `/u/${encodeURIComponent(by.handle)}/avatar.jpg?v=${by.avatar}`, person: true }
  const p = by.person
  return { name: p?.name ?? by.displayName, from: 'web', handle: null, site: p?.site ?? (by.canonicalFeedUrl ? siteOf(by.canonicalFeedUrl) : null), picture: p?.picture ?? by.logo, person: p !== null }
}

const NOBODY = { name: '', from: null, handle: null, site: null, picture: null, person: true, text: '', url: null, address: null }

// For one page: many of its posts can answer the same one, which is then read once.
export function answering(tx: ReadTx, publicUrl: string | null) {
  const posts = new Map<string, Gist | null>(), roots = new Map<string, string>()
  const post = (id: string): Gist | null => {
    if (!posts.has(id)) posts.set(id, gist(tx, id, publicUrl))
    return posts.get(id)!
  }
  const rootOf = (id: string): string => {
    if (!roots.has(id)) roots.set(id, remoteThreadRoot(tx, id))
    return roots.get(id)!
  }
  // What began the conversation of the post `id`: the first post RSC has of it, or the page that one answers. Null when that is `known`,
  // which stands there already, or nobody may see it.
  const startOf = (id: string, known: string | null = id): StartDto | null => {
    const root = rootOf(id), first = post(root)
    if (!first) return null
    if (first.page) return first.page
    return root === known ? null : { name: whoOf(first.by).name, text: first.text, url: `/post/${root}` }
  }
  const of = (item: LogicalItemDto): AnsweredDto | null => {
    const parent = item.parentLogicalItemId
    if (parent === null) { // of a page that a member answers there is pageCard
      const page = item.origin === 'remote' ? pageOf(item.replyContext, item.linkCard) : null
      return page && { ...NOBODY, name: page.name, from: 'web', site: siteOf(page.url), person: false, text: page.text, url: page.url, address: page.url, gone: false, start: null }
    }
    const there = item.origin === 'local' ? responseOf(tx, item.id) ?? elsewhereOf(tx, item.id) : farOf(tx, item, publicUrl)
    const answered = there ? null : post(parent), start = startOf(parent, there ? null : parent)
    if (there) return { ...there, gone: false, start }
    return answered ? { ...whoOf(answered.by), text: answered.text, url: `/post/${parent}`, address: answered.address, gone: false, start } : { ...NOBODY, gone: true, start }
  }
  return { of, startOf }
}

// A reply of ours to an answer from another website, while that is shown.
function responseOf(tx: ReadTx, id: string): Elsewhere | null {
  const w = keptQuery(tx,
    `SELECT w.author_name AS name, w.author_url AS authorUrl, w.site, w.page, w.content, ${ITS_PICTURE} FROM posts p JOIN webmentions w ON w.post_id = p.in_reply_to_post_id AND w.page = p.in_reply_to
     WHERE p.id = ? AND p.source = 'local' AND w.state = 'shown' AND w.published_at <> '' AND NOT ${HIDDEN_BY_ADMIN}`,
  ).get(id) as { name: string; authorUrl: string; site: string; page: string; content: string; picture: string | null; network: 'mastodon' | 'bluesky' | null } | undefined
  return w ? { name: w.name, from: w.network ?? 'web', handle: w.network && handleThere(w.authorUrl), site: w.network ? null : w.site, picture: w.picture, person: true, text: sketch.words(w.content), url: w.page, address: w.page } : null
}

// Of a post from a connected site: what that site says it answers, when that is no post.
function farOf(tx: ReadTx, item: LogicalItemDto, publicUrl: string | null): Elsewhere | null {
  const a = farAnswered(tx, item, publicUrl)
  return a && { name: a.name, from: a.network ?? 'web', handle: a.network && a.handle, site: a.network ? null : siteOf(a.address), picture: a.picture, person: true, text: sketch.words(a.content), url: a.address, address: null }
}

// And to one on Mastodon or Bluesky. Its address there is not what our page or webmention names.
function elsewhereOf(tx: ReadTx, id: string): Elsewhere | null {
  const a = keptQuery(tx,
    `SELECT a.network, a.name, a.handle, a.text, a.url, (SELECT picture FROM network_pictures WHERE answer_id = a.id) AS picture
     FROM network_replies r JOIN network_answers a ON a.id = r.answer JOIN posts p ON p.id = a.post_id WHERE r.post_id = ? AND ${shownSql('a', 'p.author_id')}`,
  ).get(id) as { network: 'mastodon' | 'bluesky'; name: string; handle: string; text: string | null; url: string | null; picture: string | null } | undefined
  return a ? { name: a.name, from: a.network, handle: a.handle.startsWith('did:') ? null : `@${a.handle}`, site: null, picture: a.picture, person: true, text: sketch.short(a.text ?? ''), url: webUrl(a.url)?.href ?? null, address: null } : null
}
