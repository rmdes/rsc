// Makes from a post what goes to another network (spec 2026-12-30-other-networks §3).
import type Database from 'better-sqlite3'
import { cardText } from '@rsc/render/src/card-text.ts'
import { renderPostHtml } from '@rsc/render/src/render.ts'
import type { Cards } from '../cards/cards.ts'
import { fitPicture } from '../cards/draw.ts'
import type { ReadLink } from '../link-cards/worker.ts'
import type { LogicalItemDto } from '../logical/types.ts'
import { ACT_CLASS, attr } from '../logical/acts.ts'
import { CANCELLED, whenWords } from '../logical/event-text.ts'
import { tagsOfPost } from '../logical/tags.ts'
import { ownEvent } from '../logical/projector.ts'
import { personVisibleSql } from '../storage/person-visible.ts'
import { picturesOf, SqlitePictures } from '../storage/pictures-sqlite.ts'
import { siteOf, webUrl } from '../webmentions/rules.ts'
import type { NetworkStore } from './store.ts'
import { firstLink } from './text.ts'
import type { CopyCard, CopyPicture, Network, Outgoing } from './types.ts'

const MAX_PICTURES = 4
const BLUESKY_PICTURE = 2_000_000
const BLUESKY_CARD_PICTURE = 1_000_000

// What tells one state of a post from another.
export interface Version { text: string; pictures: string; edited: boolean }
// Noted when a copy begins, so that edits and further attempts use the same.
export type Answered = Pick<Outgoing, 'replyTo' | 'answers'>

export function createOut({ raw, publicUrl, itemOf, copiesOf, readLink, loadPhoto, cards, siteName }: {
  raw: Database.Database
  publicUrl: string
  itemOf: (id: string) => LogicalItemDto | undefined // as an anonymous visitor sees it
  copiesOf: NetworkStore['of']
  readLink: ReadLink
  loadPhoto: (url: string) => Promise<Buffer | null>
  cards: Cards
  siteName: () => Promise<string>
}) {
  const jpegs = new SqlitePictures(raw)

  // Null: the post is gone, or not everybody may see it.
  function version(postId: string): Version | null {
    const post = raw.prepare(
      `SELECT p.title, p.content, p.content_markdown AS markdown, p.edited_at AS editedAt FROM posts p JOIN users u ON u.id = p.author_id
       WHERE p.id = ? AND p.source = 'local' AND p.local_only = 0 AND p.url IS NOT NULL AND ${personVisibleSql('u')}`,
    ).get(postId) as { title: string | null; content: string; markdown: string | null; editedAt: string | null } | undefined
    const event = ownEvent(raw, postId)
    return post ? { text: JSON.stringify([post.title, post.content, post.markdown, ...(event ? [event] : [])]), pictures: JSON.stringify(picturesOf(raw, postId)), edited: post.editedAt !== null } : null
  }

  // Every older text of a post is kept with the time of the change. Of an event only that time.
  const textChangedSince = (postId: string, at: string): boolean =>
    raw.prepare(`SELECT 1 FROM post_revisions WHERE post_id = @postId AND seen_at >= @at UNION ALL SELECT 1 FROM post_events WHERE post_id = @postId AND changed_at >= @at`).get({ postId, at }) !== undefined

  function answered(postId: string, network: Network): Answered {
    const item = itemOf(postId)
    if (item?.act) return { answers: item.act.url, replyTo: null } // a quote, which is no reply there
    const answers = item?.replyAddress ?? null
    const parent = item?.parentLogicalItemId
    if (!parent) return { answers, replyTo: answers }
    const cameBack = raw.prepare(`SELECT a.url FROM network_replies r JOIN network_answers a ON a.id = r.answer WHERE r.post_id = ? AND a.network = ?`).pluck().get(postId, network) as string | undefined
    return { answers, replyTo: cameBack ?? copiesOf([parent]).get(parent)?.find((c) => c.network === network)?.url ?? null }
  }

  async function pictures(postId: string, network: Network): Promise<CopyPicture[]> {
    const found: CopyPicture[] = []
    for (const { id, alt } of picturesOf(raw, postId).slice(0, network === 'site' ? undefined : MAX_PICTURES)) {
      const jpeg = jpegs.publicJpeg(id)
      if (jpeg) found.push({ jpeg: network === 'bluesky' && jpeg.length > BLUESKY_PICTURE ? await fitPicture(jpeg, BLUESKY_PICTURE) : jpeg, alt })
    }
    return found
  }

  async function pageCard(url: string): Promise<CopyCard | null> {
    const page = await readLink(webUrl(url)?.href ?? url) // without its #
    if (!page || page === 'away' || !(page.title || page.summary || page.picture)) return null
    const photo = page.picture ? await loadPhoto(page.picture) : null
    return {
      url, title: page.title ?? siteOf(url), description: page.summary ?? '',
      picture: photo && await fitPicture(photo, BLUESKY_CARD_PICTURE).catch(() => null),
    }
  }

  // The post itself, with the words and the picture of its link previews (api/card-routes.ts).
  async function ownCard(item: LogicalItemDto, html: string): Promise<CopyCard> {
    const site = await siteName(), author = item.selectedAuthor.displayName
    const t = cardText({ title: item.title, author, html, enclosures: item.enclosures, siteName: site })
    const drawn = t.drawable ? await cards.get({ name: author, body: t.body, site, photoUrl: t.photo }).catch(() => 'busy' as const) : 'busy'
    return {
      url: item.permalink!, title: t.ogTitle, description: t.description,
      picture: drawn !== 'busy' && drawn.jpeg.length <= BLUESKY_CARD_PICTURE ? drawn.jpeg : null,
    }
  }

  // What a post quotes. A post written here is told by itself: this site does not ask itself for pages.
  async function quotedCard({ url, item }: NonNullable<LogicalItemDto['act']>): Promise<CopyCard | null> {
    if (url === null) return null
    const quoted = item ? itemOf(item.id) : undefined
    if (quoted?.origin !== 'local') return pageCard(url)
    return { ...await ownCard(quoted, renderPostHtml({ content: quoted.content ?? '', contentMarkdown: quoted.contentMarkdown, source: 'local' })), url }
  }

  // Whether an older text had a hashtag: then the site may have a category that is gone now.
  const hadTags = (postId: string): boolean => 
    (raw.prepare(`SELECT content FROM post_revisions WHERE post_id = ? AND content LIKE '%#%'`).pluck().all(postId) as string[]).some((content) => tagsOfPost({ content, source: 'local' }).length > 0)

  // As the author wrote it, and as what it is. A site that does not know the word for a quote still has the address.
  // had: the pictures it has there. Null where it has not been before.
  function forSite(item: LogicalItemDto, now: string, had: string | null): NonNullable<Outgoing['site']> {
    const about = item.act?.url ? { property: ACT_CLASS[item.act.does].slice(2), url: item.act.url } : item.replyAddress ? { property: 'in-reply-to', url: item.replyAddress } : null
    const said = [item.event?.cancelled && `**${CANCELLED}**`, item.content].filter(Boolean).join('\n\n')
    return {
      ...(item.event && { event: item.event }), categories: item.tags.map((t) => t.name), hadCategories: hadTags(item.id),
      title: item.title, about, ...(item.act?.answer && { rsvp: item.act.answer }), markdown: item.act?.does === 'quote' && about ? `${said}\n\n<${about.url}>` : said,
      pictures: had === null || had !== now ? 'new' : 'same',
    }
  }

  async function card(item: LogicalItemDto, html: string): Promise<CopyCard | null> {
    if (item.act) return quotedCard(item.act)
    if (item.event) return ownCard(item, html)
    const page = item.parentLogicalItemId ? null : item.replyAddress
    // Below a real reply on Bluesky stands the post it answers: no card of that one.
    const url = page && !/^https:\/\/bsky\.app\/profile\/[^/]+\/post\//.test(page) ? page : firstLink(html, publicUrl)
    return url ? pageCard(url) : item.replyAddress || item.parentLogicalItemId ? null : ownCard(item, html)
  }

  // Null: as for `version`, which is the one the post was made from: it may have changed since.
  // textOnly: for an edit on Bluesky, which takes nothing else.
  async function build(postId: string, network: Network, { replyTo, answers, pictures: had = null }: Answered & { pictures?: string | null }, textOnly: boolean): Promise<{ post: Outgoing; version: Version } | null> {
    const from = version(postId), item = itemOf(postId)
    if (!from || !item?.permalink) return null
    const html = renderPostHtml({ content: item.content ?? '', contentMarkdown: item.contentMarkdown, source: 'local' })
    // Those networks have no titles: an article's is its first line. Of an event, when and where below it, and the way to
    // its page: on Mastodon that stands below every post, on Bluesky only in the card, which there is none of beside pictures.
    const { event } = item, when = event ? `${event.cancelled ? `<p>${CANCELLED}</p>` : ''}<p>${[whenWords(event), event.place].filter((s) => s !== null).map(attr).join('<br>')}</p>` : ''
    const way = event && network === 'bluesky' && from.pictures !== '[]' ? `<p><a href="${attr(item.permalink)}">${attr(item.permalink)}</a></p>` : ''
    const body = when + html
    const words = (item.title ? `<p><strong>${attr(item.title)}</strong></p>${body}` : body) + way
    // What it is about is gone: nothing is left to say there.
    if (network === 'site' && item.act && item.act.url === null) return null
    const same = network === 'site' && had === from.pictures
    const shown = textOnly || same ? [] : await pictures(postId, network)
    return {
      version: from,
      post: {
        key: postId, createdAt: item.publishedAt, url: item.permalink, html: words, answers: item.act ? item.act.url : answers, replyTo, pictures: shown, ...(item.act && { quotes: true }),
        ...(network === 'site' && { site: forSite(item, from.pictures, had) }),
        card: network === 'bluesky' && !textOnly && !shown.length ? await card(item, body) : null,
      },
    }
  }

  return { version, textChangedSince, answered, build }
}
export type Out = ReturnType<typeof createOut>
