import type { Hono, Context } from 'hono'
import { isTag, tagKey } from '@rsc/render/src/hashtags.ts'
import { renderFirehoseRss, renderRssFeed, renderJsonFeed, renderCommentsFeed, renderTagFeed, injectReplyCounts, injectSourceComments, injectAuthors, commentsFeedUrl, emittedGuid, feedChannel, feedLimit } from '../../domain/feed.ts'
import type { FarReply } from '../../conversations/store.ts'
import { asItem } from '../../conversations/told.ts'
import type { LogicalReader, LogicalStore, ReadSeam } from '../../logical/store.ts'
import type { Auth } from '../../auth.ts'
import type { UserDirectory } from '../auth.ts'
import type { Service } from '../../domain/service.ts'
import type { FeedContext } from '../../domain/feed.ts'
import type { TimelineLens, ProjectionViewer, LogicalItemDto, LogicalThreadEnvelope } from '../../logical/types.ts'
import type { NetworkStore } from '../../networks/store.ts'
import type { FromNetworks } from '../../networks/types.ts'
import type { WebmentionRouteDeps } from '../../webmentions/routes.ts'
import { jsonWrite } from '../app.ts'
import { isReply } from '../../logical/acts.ts'
import type { Numbers, Row } from '../../logical/numbers.ts'
import { clampLimit, decodeBeforeCursor, isString, readJsonBody } from './shared.ts'

// =============================================================================
// v2 ordinary read + feed surface (spec §3.4-3.6, §4.3, §4.5, §4.6) — Task 8
// =============================================================================
// Mounted (by app.ts) unconditionally, on every content path (/timeline,
// /post/:id/thread, /posts/:id/revisions, /users/rss.xml, /users/:handle/feed.*,
// /post/:id/comments.xml) plus GET /post/:id (the v2-only single-item route).

export interface LogicalReadDeps {
  store: LogicalReader & Pick<LogicalStore, 'numbersOf' | 'rowsOf' | 'goersOf' | 'hasChannel'>
  auth: Auth
  users: UserDirectory
  service: Service
  feeds: FeedContext
  webmentions?: WebmentionRouteDeps
  networks?: Pick<NetworkStore, 'of' | 'answersThere' | 'answersIn' | 'fromNetworks' | 'totals'>
}

const ROW_KINDS = ['like', 'repost', 'quote', 'bookmark', 'mention'] as const
const PLACES: Row['people'][number]['from'][] = [null, 'web', 'mastodon', 'bluesky']
const XML = { 'content-type': 'application/rss+xml; charset=utf-8' }

// The six lens selectors (spec §3.5), parsed strictly from the query BEFORE any DB
// work. Personal/local_author/publisher carry a raw key resolved inside the read
// snapshot. Anything malformed collapses to the single 'invalid' answer.
type LensSpec =
  | { kind: 'public' } | { kind: 'local' } | { kind: 'federated' }
  | { kind: 'personal'; handle: string } | { kind: 'local_author'; handle: string } | { kind: 'channel'; id: string }
  | { kind: 'publisher'; publisherId: string } | { kind: 'tag'; tag: string; author?: string; publisherId?: string }

const LENS_KEYS = ['origin', 'followed_by', 'author', 'publisher', 'federated', 'channel'] as const
// v1/legacy selectors that are invalid in v2 (spec §3.5): source, feed_type,
// top_level, and federated=false all return the same 'invalid lens'.
const FORBIDDEN_KEYS = ['source', 'feed_type', 'top_level'] as const

// A tag, and perhaps only of one member (author) or one feed (publisher).
function parseTag(c: Context): Extract<LensSpec, { kind: 'tag' }> | 'invalid' {
  const tag = c.req.param('tag') ?? c.req.query('tag') ?? '', { author, publisher: publisherId } = c.req.query()
  if (!isTag(tag) || author === '' || publisherId === '' || (author !== undefined && publisherId !== undefined) || c.req.query('origin') !== undefined || c.req.query('followed_by') !== undefined || c.req.query('federated') !== undefined) return 'invalid'
  return { kind: 'tag', tag: tagKey(tag), ...(author !== undefined && { author }), ...(publisherId !== undefined && { publisherId }) }
}

function parseLensSpec(c: Context): LensSpec | 'invalid' {
  for (const k of FORBIDDEN_KEYS) if (c.req.query(k) !== undefined) return 'invalid'
  const present: string[] = []
  if (c.req.query('tag') !== undefined) return parseTag(c)
  for (const k of LENS_KEYS) {
    const vals = c.req.queries(k)
    if (vals === undefined || vals.length === 0) continue
    if (vals.length > 1) return 'invalid' // duplicate selector
    present.push(k)
  }
  if (present.length > 1) return 'invalid' // combined selectors
  if (present.length === 0) return { kind: 'public' }
  const key = present[0]
  const v = c.req.query(key) ?? ''
  if (v === '') return 'invalid' // empty selector
  if (key === 'origin') return v === 'local' ? { kind: 'local' } : 'invalid'
  if (key === 'federated') return v === 'true' ? { kind: 'federated' } : 'invalid'
  if (key === 'followed_by') return { kind: 'personal', handle: v }
  if (key === 'author') return { kind: 'local_author', handle: v }
  if (key === 'channel') return { kind: 'channel', id: v }
  return { kind: 'publisher', publisherId: v }
}

export function mountLogicalReadRoutes(app: Hono, deps: LogicalReadDeps): void {
  const { store, auth, users, service, feeds, webmentions, networks } = deps
  const ANON: ProjectionViewer = { localAccountId: null }
  const NOT_FOUND = { error: 'not found' }

  // Optional viewer: the authenticated account when a session is present, else
  // anonymous. A read NEVER mints a guest (no ensureCoreUser) and NEVER writes.
  async function viewerAccount(c: Context, guests = true): Promise<string | null> {
    const session = await auth.api.getSession({ headers: c.req.raw.headers })
    if (!session || (!guests && (session.user as { isAnonymous?: boolean | null }).isAnonymous === true)) return null
    const u = await users.getUserByAuthUserId(session.user.id)
    return u ? u.id : null
  }

  // Where a local post is too, on other networks, and which answer from there it replies to. Only here, for the pages: feeds, the firehose and
  // the key-authed API take their items from the projector.
  function withCopies(items: LogicalItemDto[]) {
    const local = items.filter((i) => i.origin === 'local').map((i) => i.id)
    const found = networks?.of(local), answered = networks?.answersThere(local)
    return (item: LogicalItemDto) => ({ ...item, ...(found?.has(item.id) && { copies: found.get(item.id) }), answersThere: answered?.get(item.id) ?? null })
  }

  // Beside the thread, like `responses`. If it cannot be read, the page is shown without it.
  function fromNetworks({ requestedLogicalItemId: id, nodes }: LogicalThreadEnvelope) {
    try {
      return networks && nodes.some((n) => n.kind === 'item' && n.item.id === id && n.item.origin === 'local') ? networks.fromNetworks(id) : null
    } catch (err) {
      console.error(err)
      return null
    }
  }

  // What connected sites tell of the conversation: shown as the answers of other websites are, but without a Reply of their own here.
  function farIn({ nodes }: LogicalThreadEnvelope): FarReply[] {
    try {
      return store.snapshot((tx) => tx.farBelow(nodes.flatMap((n) => (n.kind === 'item' ? [n.item] : []))))
    } catch (err) {
      console.error(err)
      return []
    }
  }

  function answersIn({ requestedLogicalItemId: asked, nodes }: LogicalThreadEnvelope) {
    try {
      const local = nodes.flatMap((n) => (n.kind === 'item' && n.item.origin === 'local' ? [n.item.id] : []))
      const all = networks?.answersIn([...new Set([...local.filter((id) => id === asked), ...local])]) ?? []
      // What answers a reply that is not on this page would stand in the wrong place, and so would what answers that. Parents are older.
      const here = new Set(nodes.map((n) => (n.kind === 'item' ? n.item.id : n.logicalItemId)))
      return all.filter((a) => (a.parentKey === null || here.has(a.parentKey)) && here.add(a.key))
    } catch (err) {
      console.error(err)
      return []
    }
  }

  function tagLens(tx: ReadSeam, spec: Extract<LensSpec, { kind: 'tag' }>, viewerId: string | null): Extract<TimelineLens, { kind: 'tag' }> | null {
    const author = spec.author === undefined ? undefined : tx.resolveLocalAccount(spec.author, viewerId), publisher = spec.publisherId === undefined ? undefined : tx.resolvePublisher(spec.publisherId)
    if ((spec.author !== undefined && !author) || (spec.publisherId !== undefined && !publisher)) return null
    return { kind: 'tag', tag: spec.tag, ...(author && { author }), ...(publisher && { publisher }) }
  }

  // --- GET /timeline (spec §3.5) ------------------------------------------
  app.get('/timeline', async (c) => {
    const spec = parseLensSpec(c)
    if (spec === 'invalid') return c.json({ error: 'invalid lens' }, 400)
    const before = decodeBeforeCursor(c)
    if (before === 'invalid') return c.json({ error: 'invalid cursor' }, 400)
    const limit = clampLimit(c.req.query('limit'))
    const me = await viewerAccount(c), viewer: ProjectionViewer = { localAccountId: me }
    // A channel exists for its owner only; for everybody else it is an address that is not there.
    const owner = spec.kind === 'channel' && me !== null && store.hasChannel(me, spec.id) ? await service.getUser(me) : undefined
    const result = store.snapshot((tx) => {
      let lens: TimelineLens
      if (spec.kind === 'personal' || spec.kind === 'local_author') {
        const acc = tx.resolveLocalAccount(spec.handle, viewer.localAccountId)
        if (!acc) return 'notfound' as const
        lens = spec.kind === 'personal' ? { kind: 'personal', account: acc } : { kind: 'local_author', account: acc }
      } else if (spec.kind === 'publisher') {
        const pub = tx.resolvePublisher(spec.publisherId)
        if (!pub) return 'notfound' as const
        lens = { kind: 'publisher', publisher: pub }
      } else if (spec.kind === 'channel') {
        if (!owner) return 'notfound' as const
        lens = { kind: 'channel', account: { id: owner.id, handle: owner.handle, displayName: owner.displayName }, channel: spec.id }
      } else if (spec.kind === 'tag') {
        const found = tagLens(tx, spec, viewer.localAccountId)
        if (!found) return 'notfound' as const
        lens = found
      } else {
        lens = { kind: spec.kind }
      }
      const found = tx.projectTimeline({ lens, before, limit, viewer }), page = { ...found, timeline: found.timeline.map((i) => (isReply(i) ? { ...i, answers: tx.answeredOf(i) } : i)) }
      // What they have not read is told to the member themselves, in what they follow.
      if (me === null || !(lens.kind === 'channel' || (lens.kind === 'personal' && lens.account.id === me))) return page
      const { unread, asOf } = tx.unreadOf(me, page.timeline.map((i) => i.id))
      return { ...page, asOf, timeline: page.timeline.map((i) => (unread.has(i.id) ? { ...i, unread: true as const } : i)) }
    })
    if (result === 'notfound') return c.json(NOT_FOUND, 404)
    return c.json({ ...result, timeline: result.timeline.map(withCopies(result.timeline)) })
  })

  // --- GET /post/:id — deliberate v2-only single-item route (spec §3.4) ----
  app.get('/post/:id', async (c) => {
    const viewer: ProjectionViewer = { localAccountId: await viewerAccount(c) }
    const env = store.snapshot((tx) => {
      const item = tx.projectItem(c.req.param('id') ?? '', viewer)
      return item ? { model: 'logical-v2' as const, item, journalCursor: tx.journalCursor() } : null
    })
    if (!env) return c.json(NOT_FOUND, 404)
    return c.json(env)
  })

  // Beside the thread, never in it. If they cannot be read, it is shown without them.
  function responsesTo(env: LogicalThreadEnvelope) {
    try {
      // Without a public URL the feature is off, also for what arrived before.
      if (webmentions?.publicUrl) {
        const { store: responses, publicUrl } = webmentions
        // All of the conversation: what the viewed post answers can be one of them. What is below it has its own share, so that a long
        // conversation above takes none away. Parents come first in nodes.
        const below = new Set([env.requestedLogicalItemId]), others: string[] = []
        for (const n of env.nodes) {
          const [id, parent] = n.kind === 'item' ? [n.item.id, n.item.parentLogicalItemId] : [n.logicalItemId, n.parentLogicalItemId]
          if (parent && below.has(parent)) below.add(id)
          else if (!below.has(id)) others.push(id)
        }
        const mode = responses.acceptingPost(env.requestedLogicalItemId)?.mode ?? 'off'
        return {
          responses: { replies: [...responses.forThread(others).replies, ...responses.forThread([...below]).replies] },
          webmentionEndpoint: mode !== 'off' ? `${publicUrl}/webmention` : null,
          answering: responses.answeredBy(env.requestedLogicalItemId),
        }
      }
    } catch (err) {
      console.error(err)
    }
    return { responses: { replies: [] }, webmentionEndpoint: null, answering: null }
  }

  // Who liked, reposted, quoted, bookmarked or mentioned the post: here and by feed or webmention, then on other networks. The same
  // that is counted in /numbers.
  function rowsBelow(id: string, there: FromNetworks | null): Row[] {
    try {
      const rows = new Map(store.rowsOf(id).map((r) => [r.kind, r]))
      for (const { network, kind, count, people } of there?.lines ?? []) {
        if (network === 'site') continue
        const as = kind === 'like' ? 'like' : 'repost', row = rows.get(as) ?? { kind: as, count: 0, people: [] }
        rows.set(as, { kind: as, count: row.count + count, people: [...row.people, ...people.map((p) => ({ name: p.name, from: network, handle: p.handle.startsWith('did:') ? null : `@${p.handle}`, site: null, url: p.profile, picture: p.picture }))] })
      }
      return ROW_KINDS.flatMap((kind) => rows.get(kind) ?? []).map((r) => ({ ...r, people: r.people.sort((a, b) => PLACES.indexOf(a.from) - PLACES.indexOf(b.from)).slice(0, 100) }))
    } catch (err) {
      console.error(err)
      return []
    }
  }

  // --- GET /post/:id/thread (spec §4.3) ------------------------------------
  app.get('/post/:id/thread', async (c) => {
    const viewer: ProjectionViewer = { localAccountId: await viewerAccount(c) }
    const env = store.snapshot((tx) => tx.projectThread(c.req.param('id') ?? '', viewer))
    if (!env) return c.json(NOT_FOUND, 404)
    const copied = withCopies(env.nodes.flatMap((n) => (n.kind === 'item' ? [n.item] : [])))
    const asked = env.nodes.find((n) => n.kind === 'item' && n.item.id === env.requestedLogicalItemId)
    const root = env.nodes.find((n) => n.kind === 'item' && n.item.id === env.rootId)
    const goes = asked?.kind === 'item' && asked.item.event ? store.goersOf(env.requestedLogicalItemId) : undefined
    const there = fromNetworks(env), answers = answersIn(env), item = asked?.kind === 'item' ? asked.item : null
    // Of the post that was asked for, and of the first one: what that answers stands nowhere else.
    const said = store.snapshot((tx) => new Map([item, root?.kind === 'item' ? root.item : null].flatMap((i) => (i && isReply(i) ? [[i, tx.answeredOf(i)]] : []))))
    const rows = asked?.kind === 'item' ? rowsBelow(env.requestedLogicalItemId, there) : []
    const nodes = env.nodes.map((n) => (n.kind === 'item' ? { ...n, item: { ...copied(n.item), ...(said.has(n.item) && { answers: said.get(n.item) }) } } : n))
    const told = responsesTo(env), far = farIn(env)
    return c.json({ ...env, nodes, ...(goes && { goes }), ...told, responses: { replies: [...told.responses.replies, ...far] }, rows, fromNetworks: answers.length ? { answers } : null }, env.deleted ? 410 : 200)
  })

  // --- POST /numbers: likes and reposts, for a page of posts ------------------
  // A read; POST because of the many ids. mine: only of the session's own member.
  app.post('/numbers', jsonWrite, async (c) => {
    const posts = (await readJsonBody(c))?.posts
    if (!Array.isArray(posts) || posts.length < 1 || posts.length > 500 || !posts.every((id) => isString(id, 1, 64))) return c.json({ error: 'posts invalid' }, 400)
    const found = store.numbersOf(posts, await viewerAccount(c, false))
    const there = networks?.totals([...found.values()].flatMap((n) => n.post ?? []))
    const said = ({ post, reposts, likes, mine, answer, written }: Numbers) => {
      const more = post ? there?.get(post) : undefined
      return { reposts: reposts + (more?.shares ?? 0), likes: likes + (more?.likes ?? 0), mine, ...(answer && { answer }), ...(written.length && { written }) }
    }
    return c.json({ numbers: Object.fromEntries([...found].map(([id, n]) => [id, said(n)])) })
  })

  // --- GET /posts/:id/revisions — history (spec §4.5) ----------------------
  app.get('/posts/:id/revisions', async (c) => {
    const viewer: ProjectionViewer = { localAccountId: await viewerAccount(c) }
    const env = store.snapshot((tx) => tx.projectHistory(c.req.param('id') ?? '', viewer))
    if (!env) return c.json(NOT_FOUND, 404)
    return c.json(env)
  })

  // --- feeds (spec §4.6): central projector, no placeholders ---------------

  // The all-users firehose: origin=local WITHOUT the river predicate (transports
  // local replies). Static route — wins over /users/:handle/feed.xml.
  app.get('/users/rss.xml', async (c) => {
    const limit = await feedLimit(service)
    const items = store.snapshot((tx) => tx.projectLocalActivity({ authorId: null, limit }))
    const xml = injectReplyCounts(renderFirehoseRss(items, feeds), items, feeds)
    return c.body(xml, 200, XML)
  })

  // Local-account feeds use the local_author (activity) lens. A remote handle
  // redirects to its origin feed exactly like v1 (existing URLs stay stable).
  async function feedAccount(c: Context): Promise<{ id: string } | Response> {
    const handle = (c.req.param('handle') ?? '').toLowerCase()
    const user = await service.getPublicUser(handle)
    if (!user) return c.json({ error: 'unknown user' }, 404)
    if (user.kind === 'remote') {
      if (!user.feedUrl) return c.json({ error: 'unknown user' }, 404)
      return c.redirect(user.feedUrl, 302)
    }
    return { id: user.id }
  }

  app.get('/users/:handle/feed.xml', async (c) => {
    const r = await feedAccount(c)
    if (r instanceof Response) return r
    const limit = await feedLimit(service)
    const items = store.snapshot((tx) => tx.projectLocalActivity({ authorId: r.id, limit }))
    const channel = feedChannel((c.req.param('handle') ?? '').toLowerCase(), items, c.req.param('handle') ?? '')
    const xml = injectReplyCounts(renderRssFeed(channel, items, feeds), items, feeds)
    return c.body(xml, 200, XML)
  })

  app.get('/users/:handle/feed.json', async (c) => {
    const r = await feedAccount(c)
    if (r instanceof Response) return r
    const limit = await feedLimit(service)
    const items = store.snapshot((tx) => tx.projectLocalActivity({ authorId: r.id, limit }))
    const channel = feedChannel((c.req.param('handle') ?? '').toLowerCase(), items, c.req.param('handle') ?? '')
    return c.body(renderJsonFeed(channel, items, feeds), 200, { 'content-type': 'application/feed+json; charset=utf-8' })
  })

  // All public posts with a tag, of members and of feeds. Web serves it (routes/tag).
  app.get('/tag/:tag/feed.xml', async (c) => {
    const spec = parseTag(c)
    if (spec === 'invalid') return c.json(NOT_FOUND, 404)
    const limit = await feedLimit(service)
    const page = store.snapshot((tx) => {
      const lens = tagLens(tx, spec, null)
      return lens && { lens, items: tx.projectTimeline({ lens: { ...lens, forFeed: true }, before: null, limit, viewer: ANON }).timeline }
    })
    return page?.items.length ? c.body(injectReplyCounts(renderTagFeed(page.lens, page.items, feeds), page.items, feeds), 200, XML) : c.json(NOT_FOUND, 404)
  })

  // Comments feed: ordinary-visible direct replies (spec §4.6), never placeholders, and the answers from websites, Mastodon and Bluesky that
  // stand below the post on its page. ?answer: of one of those, what answers it. ?deep=1: the whole conversation at once, for another RSC.
  app.get('/post/:id/comments.xml', (c) => {
    const id = c.req.param('id') ?? '', to = c.req.query('answer'), deep = c.req.query('deep') === '1'
    const data = store.snapshot((tx) => {
      const item = tx.projectItem(id, ANON)
      if (!item) return null
      const below = new Set([id]), replies: LogicalItemDto[] = []
      for (const n of tx.projectThread(id, ANON)?.nodes ?? []) {
        const [nid, parent] = n.kind === 'item' ? [n.item.id, n.item.parentLogicalItemId] : [n.logicalItemId, n.parentLogicalItemId]
        if (parent === null || !below.has(parent)) continue
        below.add(nid)
        if (n.kind === 'item' && (deep || parent === id)) replies.push(n.item)
      }
      return { item, replies }
    })
    if (!data) return c.json({ error: 'unknown post' }, 404)
    const { item, replies } = data, { answers, answered } = (item.origin === 'local' && feeds.told?.of(id, replies.map((r) => r.id))) || { answers: [], answered: new Map<string, string>() }
    const one = to === undefined ? null : answers.find((a) => a.key === to)
    if (one === undefined) return c.json({ error: 'unknown answer' }, 404)
    const told = deep ? answers : answers.filter((a) => a.parent === (one?.address ?? null))
    // RSS convention is newest first; the order on the page is another one.
    const items = [...(one ? [] : replies), ...told.map((a) => asItem(a, item, emittedGuid(item)))].sort((a, b) => (a.publishedAt !== b.publishedAt ? (a.publishedAt < b.publishedAt ? 1 : -1) : a.id < b.id ? -1 : 1))
    let xml = injectReplyCounts(renderCommentsFeed(item, items, feeds, one ? `?answer=${encodeURIComponent(one.key)}` : deep ? '?deep=1' : ''), one ? [] : replies, feeds)
    if (feeds.publicUrl && !deep) {
      const at = commentsFeedUrl(feeds.publicUrl, id)
      xml = injectSourceComments(xml, told.flatMap((a) => { const count = answers.filter((b) => b.parent === a.address).length; return count ? [{ guid: a.address, count, feedUrl: `${at}?answer=${encodeURIComponent(a.key)}` }] : [] }))
    }
    xml = injectAuthors(xml, [...told.map((a) => ({ guid: a.address, author: a })), ...replies.flatMap((r) => (answered.has(r.id) && !one ? [{ guid: emittedGuid(r), answers: answered.get(r.id)! }] : []))])
    return c.body(xml, 200, XML)
  })
}
