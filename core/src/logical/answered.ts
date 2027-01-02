// Whom a post answers, and which post began the conversation: the same for a member, a feed, a website, Mastodon and Bluesky.
// Asked only for what is shown in a list, or for the one post a page is of: a conversation shows it by its order.
import { handleThere } from '@rsc/render/src/handle-there.ts'
import { shownSql } from '../networks/shown.ts'
import { siteOf, webUrl } from '../webmentions/rules.ts'
import { HIDDEN_BY_ADMIN, ITS_PICTURE } from '../webmentions/seen-by-feed.ts'
import { keptQuery, type ReadTx } from './database.ts'
import { projectItem, remoteThreadRoot, sketch } from './projector.ts'
import type { AnsweredDto, LogicalItemDto, SelectedAuthor, StartDto } from './types.ts'

type Who = Pick<AnsweredDto, 'name' | 'from' | 'handle' | 'site' | 'picture' | 'person'>
const ANYBODY = { localAccountId: null }

// Somebody by the author of their post.
export function whoOf(by: SelectedAuthor): Who {
  if (by.kind === 'local') return { name: by.displayName, from: null, handle: `@${by.handle}`, site: null, picture: by.avatar && `/u/${encodeURIComponent(by.handle)}/avatar.jpg?v=${by.avatar}`, person: true }
  const p = by.person
  return { name: p?.name ?? by.displayName, from: 'web', handle: null, site: p?.site ?? (by.canonicalFeedUrl ? siteOf(by.canonicalFeedUrl) : null), picture: p?.picture ?? by.logo, person: p !== null }
}

const NOBODY = { name: '', from: null, handle: null, site: null, picture: null, person: true, text: '', url: null }

export function answeredOf(tx: ReadTx, item: LogicalItemDto, publicUrl: string | null): AnsweredDto | null {
  const parent = item.parentLogicalItemId
  if (parent === null) return item.origin === 'remote' ? pageOf(item) : null // of a page that a member answers there is pageCard
  const there = item.origin === 'local' ? responseOf(tx, item.id) ?? elsewhereOf(tx, item.id) : null
  const post = there ? null : projectItem(tx, parent, ANYBODY, publicUrl)
  const start = startOf(tx, parent, there ? null : parent, publicUrl)
  if (there) return { ...there, gone: false, start }
  return post ? { ...whoOf(post.selectedAuthor), text: wordsOf(tx, parent, publicUrl), url: `/post/${parent}`, gone: false, start } : { ...NOBODY, gone: true, start }
}

const wordsOf = (tx: ReadTx, id: string, publicUrl: string | null): string => {
  const post = sketch(tx, id, publicUrl)
  return post?.title ?? post?.text ?? ''
}

// A feed names a page that RSC does not have: what the feed says of it, then what the page does.
function pageOf({ replyContext: said, linkCard, replyAddress }: LogicalItemDto): AnsweredDto | null {
  if (!said?.url || !webUrl(replyAddress)) return null
  const card = linkCard?.kind === 'link' ? linkCard : null, site = siteOf(said.url)
  return { ...NOBODY, name: said.authorLabel ?? site, from: 'web', site, person: false, text: said.snippet ?? card?.title ?? card?.summary ?? '', url: said.url, gone: false, start: null }
}

// A reply of ours to an answer from another website, while that is shown.
function responseOf(tx: ReadTx, id: string): (Who & { text: string; url: string }) | null {
  const w = keptQuery(tx,
    `SELECT w.author_name AS name, w.author_url AS authorUrl, w.site, w.page, w.content, ${ITS_PICTURE} FROM posts p JOIN webmentions w ON w.post_id = p.in_reply_to_post_id AND w.page = p.in_reply_to
     WHERE p.id = ? AND p.source = 'local' AND w.state = 'shown' AND w.published_at <> '' AND NOT ${HIDDEN_BY_ADMIN}`,
  ).get(id) as { name: string; authorUrl: string; site: string; page: string; content: string; picture: string | null; network: 'mastodon' | 'bluesky' | null } | undefined
  return w ? { name: w.name, from: w.network ?? 'web', handle: w.network && handleThere(w.authorUrl), site: w.network ? null : w.site, picture: w.picture, person: true, text: sketch.words(w.content), url: w.page } : null
}

// And to one on Mastodon or Bluesky.
function elsewhereOf(tx: ReadTx, id: string): (Who & { text: string; url: string | null }) | null {
  const a = keptQuery(tx,
    `SELECT a.network, a.name, a.handle, a.text, a.url, (SELECT picture FROM network_pictures WHERE answer_id = a.id) AS picture
     FROM network_replies r JOIN network_answers a ON a.id = r.answer JOIN posts p ON p.id = a.post_id WHERE r.post_id = ? AND ${shownSql('a', 'p.author_id')}`,
  ).get(id) as { network: 'mastodon' | 'bluesky'; name: string; handle: string; text: string | null; url: string | null; picture: string | null } | undefined
  return a ? { name: a.name, from: a.network, handle: a.handle.startsWith('did:') ? null : `@${a.handle}`, site: null, picture: a.picture, person: true, text: sketch.short(a.text ?? ''), url: webUrl(a.url)?.href ?? null } : null
}

// What began the conversation of the post `id`: the first post RSC has of it, or the page that one answers. Null when that is `known`, which
// stands there already, or nobody may see it.
export function startOf(tx: ReadTx, id: string, known: string | null, publicUrl: string | null): StartDto | null {
  const root = remoteThreadRoot(tx, id), first = projectItem(tx, root, ANYBODY, publicUrl)
  if (!first) return null
  const { pageCard: card, replyAddress } = first
  const page = first.origin === 'remote' ? pageOf(first) : card ? { name: card.author?.name ?? card.site, text: card.title ?? card.summary ?? '', url: replyAddress } : first.act === null && replyAddress ? { name: siteOf(replyAddress), text: '', url: replyAddress } : null
  if (page?.url) return { name: page.name, text: page.text, url: page.url }
  return root === known ? null : { name: whoOf(first.selectedAuthor).name, text: wordsOf(tx, root, publicUrl), url: `/post/${root}` }
}
