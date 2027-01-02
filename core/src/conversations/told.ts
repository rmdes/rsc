// What this site tells others of the answers to a post made here that are no posts: from websites (webmentions), Mastodon and Bluesky. They
// stand in the comments feed of the post, so that other sites show the same conversation (page "One conversation on every RSC", 2027-01-02).
// Only what is shown on the post's own page: both stores say that themselves.
import { createHash } from 'node:crypto'
import { handleThere } from '@rsc/render/src/handle-there.ts'
import { sanitize } from '@rsc/render/src/render.ts'
import type { LogicalItemDto } from '../logical/types.ts'
import type { NetworkStore } from '../networks/store.ts'
import { webUrl } from '../webmentions/rules.ts'
import type { WebmentionStore } from '../webmentions/store.ts'

// parent: the address of the answer, or of the post here, that it answers; null: the post itself.
export interface Told {
  key: string; address: string; parent: string | null; name: string; html: string; publishedAt: string
  network: 'mastodon' | 'bluesky' | null; handle: string | null; profile: string | null; picture: string | null
}
export interface ToldOfPost { answers: Told[]; answered: Map<string, string> } // answered: of a post here that answers one of them, which address
// What a feed says of a post: how many more answers, and a mark that changes with anything about them.
export interface More { count: number; version: string }

const escape = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

// The feed of whoever wrote it. Mastodon and Bluesky have one for every account.
export const feedOfAuthor = ({ network, profile, address }: Pick<Told, 'network' | 'profile' | 'address'>): string =>
  network === 'bluesky' && profile ? `${profile}/rss` : network === 'mastodon' && profile && /^\/@[^/]+$/.test(new URL(profile).pathname) ? `${profile}.rss` : profile ?? address

export type Tell = ReturnType<typeof createTold>

export function createTold({ webmentions, networks, permalinkOf, repliesByFeed }: {
  webmentions: Pick<WebmentionStore, 'forThread' | 'withReplies'> | null // null: webmentions are off
  networks: Pick<NetworkStore, 'answersIn' | 'repliedTo' | 'withAnswers'>
  permalinkOf: (postId: string) => string | null
  repliesByFeed: (postIds: string[]) => Map<string, string[]> // from other sites: a site that is not connected with those does not know them
}) {
  function of(postId: string): ToldOfPost {
    const replies = webmentions?.forThread([postId]).replies ?? [], there = networks.answersIn([postId])
    // By key, as an address may have gone. What answers a reply that was deleted stands nowhere on the page, nor does what answers that; an
    // answer is younger than what it answers.
    const addressOf = new Map<string, string>()
    const standing = there.filter((a) => {
      const to = a.parentKey === null ? postId : addressOf.get(a.parentKey) ?? permalinkOf(a.parentKey)
      return to !== null && addressOf.set(a.key, a.url)
    })
    const answers: Told[] = [
      ...replies.map((r): Told => ({ key: r.id, address: r.page, parent: null, name: r.authorName, html: sanitize(r.content), publishedAt: r.publishedAt, network: r.network, handle: r.network && handleThere(r.authorUrl ?? ''), profile: r.authorUrl, picture: r.picture })),
      ...standing.map((a): Told => ({
        key: a.key, address: a.url, parent: a.parentKey === null ? null : addressOf.get(a.parentKey) ?? permalinkOf(a.parentKey), name: a.name, html: `<p>${escape(a.text).replaceAll('\n', '<br>')}</p>`, publishedAt: a.publishedAt,
        network: a.network === 'site' ? null : a.network, handle: a.handle.startsWith('did:') ? null : `@${a.handle}`, profile: a.profile, picture: a.picture,
      })),
    ].filter((a) => webUrl(a.address))
    const shown = new Set(answers.map((a) => a.address))
    const answered = new Map([...replies.flatMap((r) => r.answers.map((id): [string, string] => [id, r.page])), ...networks.repliedTo(postId).map((r): [string, string] => [r.id, r.url])].filter(([, to]) => shown.has(to)))
    return { answers, answered }
  }

  // Of these posts, those that have any: most have none, and every feed asks.
  function more(postIds: string[]): Map<string, More> {
    const byFeed = repliesByFeed(postIds), some = new Set([...(webmentions?.withReplies(postIds) ?? []), ...networks.withAnswers(postIds), ...byFeed.keys()])
    return new Map([...some].flatMap((id) => {
      const { answers, answered } = of(id), others = byFeed.get(id) ?? []
      if (!answers.length && !others.length) return []
      const version = createHash('sha256').update(JSON.stringify([answers, [...answered], others])).digest('hex').slice(0, 12)
      return [[id, { count: answers.filter((a) => a.parent === null).length, version }]]
    }))
  }

  return { of, more }
}

// As an item of a feed. `post`: the one they answer.
export const asItem = (a: Told, post: LogicalItemDto, parentRef: string): LogicalItemDto => ({
  ...post, id: a.key, origin: 'remote', parentLogicalItemId: post.id, title: null, titleIsText: false, content: a.html, contentMarkdown: null, permalink: a.address, originGuid: a.address,
  inReplyToRef: a.parent ?? parentRef, act: null, event: null, tags: [], enclosures: [], linkCard: null, pageCard: null, publishedAt: a.publishedAt, updatedAt: null, directReplyCount: 0,
  selectedAuthor: { kind: 'remote_publisher', id: a.key, displayName: a.name, canonicalFeedUrl: feedOfAuthor(a), profileAvailable: false, attributionLevel: 'source_scoped_fallback', person: null, logo: null },
  parentFeed: a.parent === null && post.selectedAuthor.kind === 'local' ? { handle: post.selectedAuthor.handle, url: null, title: post.selectedAuthor.displayName } : null,
})
