// The answers that connected sites tell of their own posts (told.ts there), and which of them are shown here. They stand only in the
// conversation: in no timeline, feed, number or For you.
import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import { decodeEntities } from '@rsc/render/src/plaintext.ts'
import type { LogicalItemDto } from '../logical/types.ts'
import { keptQuery, type ReadTx, type WriteTx } from '../logical/database.ts'
import { approvedInstanceFor, instancePrefix, instanceSql, prefixUpperBound } from '../logical/membership.ts'
import { isTombstoned } from '../logical/tombstones.ts'
import { bridged } from '../webmentions/bridged.ts'
import { authorKey, decide, siteOf, type Rule } from '../webmentions/rules.ts'
import { HIDDEN_BY_ADMIN } from '../webmentions/seen-by-feed.ts'
import { itemsAt } from '../webmentions/store.ts'
import { withoutTexts } from './texts.ts'

// parent: the address it answers, null for the post itself. feed: of its author.
export interface FarAnswer {
  address: string; parent: string | null; name: string; network: 'mastodon' | 'bluesky' | null; handle: string | null; profile: string | null; picture: string | null; feed: string | null; content: string; publishedAt: string
}
export interface Conversation { answers: FarAnswer[]; replies: [reply: string, answers: string][] } // replies: a post there and the answer it answers
export interface ConversationJob { address: string; feedUrl: string; version: string; attempts: number }
export interface FarShown extends FarAnswer { id: string; conversation: string }

const MINUTE_MS = 60_000, DAY_MS = 86_400_000
const NEVER = '9999'
const plus = (at: string, ms: number): string => new Date(Date.parse(at) + ms).toISOString()
const originOf = (address: string): string => new URL(address).origin
const allowed = (tx: ReadTx, address: string): boolean => approvedInstanceFor(tx, address)?.governance === 'allowed'

// What a feed that was just read says of its posts: the mark of the answers that are no posts. Only of a connected site, only of its own
// posts, and only by RSC's own attribute, so nothing is ever asked of other software.
export function noteConversations(tx: WriteTx, feedUrl: string, doc: string, now: string): void {
  const marked = doc.includes('rsc:version="')
  if (!marked && keptQuery(tx, `SELECT 1 FROM conversations LIMIT 1`).get() === undefined) return
  if (!allowed(tx, feedUrl)) return
  const origin = originOf(feedUrl)
  for (const item of withoutTexts(doc).split(/<\/item\s*>/).slice(0, -1)) {
    const guid = /<guid(?:\s[^<>]*)?>([^<]*)<\/guid>/.exec(item), address = guid && decodeEntities(guid[1]).trim()
    const id = address?.startsWith(`${origin}/post/`) ? /^[\w-]{1,64}$/.exec(address.slice(origin.length + 6))?.[0] : undefined
    if (!id) continue
    const comments = /<source:comments\s[^<>]*>/.exec(item)?.[0] ?? ''
    const version = /\srsc:version="([\w-]{1,64})"/.exec(comments)?.[1] ?? '', had = (keptQuery(tx, `SELECT version FROM conversations WHERE address = ?`).get(address) as { version: string } | undefined)?.version
    // Without the mark there are none any more.
    if (had === undefined ? version : version !== had) {
      keptQuery(tx,
        `INSERT INTO conversations (address, feed_url, version, due_at) VALUES (@address, @feed, @version, @now)
         ON CONFLICT (address) DO UPDATE SET feed_url = excluded.feed_url, version = excluded.version, due_at = excluded.due_at, attempts = 0, quiet = 0`,
      ).run({ address, feed: `${origin}/post/${id}/comments.xml`, version, now })
    }
  }
}

export class ConversationStore {
  private raw: Database.Database
  constructor(raw: Database.Database) {
    this.raw = raw
  }

  // What has changed goes before what is only looked at again.
  next(now: string): ConversationJob | undefined {
    return keptQuery(this.raw, `SELECT address, feed_url AS feedUrl, version, attempts FROM conversations WHERE due_at <= ? ORDER BY quiet, due_at LIMIT 1`).get(now) as ConversationJob | undefined
  }

  // forget: the site is connected no more, or blocked. later: it is paused, or its post is not here (yet).
  standing(job: ConversationJob): 'ask' | 'later' | 'forget' {
    const site = approvedInstanceFor(this.raw, job.address)
    if (site?.governance !== 'allowed') return 'forget'
    if (itemsAt(this.raw, job.address).length === 0) return job.attempts < 3 ? 'later' : 'forget'
    return (keptQuery(this.raw, `SELECT operation FROM remote_sources_v2 WHERE id = ?`).get(site.id) as { operation: string }).operation === 'enabled' ? 'ask' : 'later'
  }

  // What an admin hid is remembered apart.
  forget(address: string): void {
    this.raw.prepare(`DELETE FROM conversations WHERE address = ?`).run(address)
  }

  // Ten minutes, then twice as long each time, at most a day.
  putOff(job: ConversationJob, now: string): void {
    keptQuery(this.raw, `UPDATE conversations SET due_at = @due, attempts = attempts + 1 WHERE address = @address AND version = @version`)
      .run({ address: job.address, version: job.version, due: plus(now, Math.min(DAY_MS, 10 * MINUTE_MS * 2 ** Math.min(job.attempts, 10))) })
  }

  // All that is due of one site.
  putOffSite(job: ConversationJob, now: string, until: string): void {
    const start = `${originOf(job.address)}/post/`
    this.raw.prepare(`UPDATE conversations SET due_at = @until WHERE due_at <= @now AND address >= @start AND address < @end`).run({ now, until, start, end: `${start}\uffff` })
  }

  // What is no longer there goes. Looked at again after a day, then after twice as long each time, at most a month: the post may have left
  // the feed that would say that something has changed.
  save(job: ConversationJob, found: Conversation, now: string): void {
    this.raw.transaction(() => {
      const { address } = job, row = this.raw.prepare(`SELECT quiet FROM conversations WHERE address = ? AND version = ?`).get(address, job.version) as { quiet: number } | undefined
      if (!row) return // said anew meanwhile
      this.raw.prepare(`DELETE FROM conversation_answers WHERE conversation = ? AND address NOT IN (SELECT value FROM json_each(?))`).run(address, JSON.stringify(found.answers.map((a) => a.address)))
      const put = this.raw.prepare(
        `INSERT INTO conversation_answers (id, conversation, address, parent, name, network, handle, profile, picture, feed, content, published_at)
         VALUES (@id, @conversation, @address, @parent, @name, @network, @handle, @profile, @picture, @feed, @content, @publishedAt)
         ON CONFLICT (conversation, address) DO UPDATE SET parent = excluded.parent, name = excluded.name, network = excluded.network, handle = excluded.handle, profile = excluded.profile,
           picture = excluded.picture, feed = excluded.feed, content = excluded.content, published_at = excluded.published_at`,
      )
      for (const a of found.answers) put.run({ ...a, id: randomUUID(), conversation: address })
      this.raw.prepare(`DELETE FROM conversation_replies WHERE conversation = ?`).run(address)
      const link = this.raw.prepare(`INSERT OR IGNORE INTO conversation_replies (conversation, reply, answers) VALUES (?, ?, ?)`)
      // A site says it of its own posts only, never of anybody else's.
      for (const [reply, answers] of found.replies) if (originOf(reply) === originOf(address)) link.run(address, reply, answers)
      if (!job.version) this.forget(address)
      else this.raw.prepare(`UPDATE conversations SET attempts = 0, quiet = ?, due_at = ? WHERE address = ?`).run(row.quiet + 1, found.answers.length ? plus(now, Math.min(30, 2 ** Math.min(row.quiet, 5)) * DAY_MS) : NEVER, address)
    }).immediate()
  }

  // By an admin, for everybody: wherever this answer is told, also later.
  hide(address: string, hidden: boolean, now: string): boolean {
    if (!hidden) return this.raw.prepare(`DELETE FROM conversation_hidden WHERE address = ?`).run(address).changes > 0
    return this.raw.prepare(
      `INSERT INTO conversation_hidden (address, name, content, conversation, hidden_at) SELECT address, name, content, conversation, ? FROM conversation_answers WHERE address = ? LIMIT 1
       ON CONFLICT DO UPDATE SET hidden_at = excluded.hidden_at`,
    ).run(now, address).changes > 0
  }

  hiddenOnes(): { name: string; address: string; content: string; post: string | null }[] {
    const rows = this.raw.prepare(`SELECT name, address, content, conversation FROM conversation_hidden ORDER BY hidden_at DESC, address LIMIT 200`).all() as { name: string; address: string; content: string; conversation: string }[]
    return rows.map(({ conversation, ...r }) => ({ ...r, post: itemsAt(this.raw, conversation)[0] ?? null }))
  }
}

// ---- what is shown ----

const COLUMNS = `a.id, a.conversation, a.address, a.parent, a.name, a.network, a.handle, a.profile, a.picture, a.feed, a.content, a.published_at AS publishedAt`

// Whether everybody may see it: its site is connected, no admin hid it or what it is here, and whoever wrote it is blocked in none of the
// three ways. Remembers, for one page.
function visibility(tx: ReadTx) {
  const sites = new Map<string, boolean>(), feeds = new Map<string, boolean>()
  const once = (known: Map<string, boolean>, key: string, ask: () => boolean): boolean => {
    if (!known.has(key)) known.set(key, ask())
    return known.get(key)!
  }
  const rules = keptQuery(tx, `SELECT 1 AS byAdmin, action, covers, site, author_url AS authorUrl FROM webmention_rules WHERE owner_id IS NULL AND action = 'block'`).all() as Rule[]
  return (a: FarShown): boolean =>
    once(sites, originOf(a.conversation), () => allowed(tx, a.conversation))
    && decide({ site: siteOf(a.address), authorUrl: authorKey(a.profile) }, 'accept', rules) !== 'drop'
    && !(a.feed !== null && once(feeds, a.feed, () => isBlockedFeed(tx, a.feed!)))
    && !isBlockedThere(tx, a)
    && keptQuery(tx, `SELECT 1 WHERE EXISTS (SELECT 1 FROM conversation_hidden WHERE address = @address) OR EXISTS (SELECT 1 FROM network_answers WHERE url = @address AND by_admin = 1) OR EXISTS (SELECT 1 FROM (SELECT @address AS page) w WHERE ${HIDDEN_BY_ADMIN})`).get({ address: a.address }) === undefined
}

// The feed, all of its site, or a feed that was deleted for good.
function isBlockedFeed(tx: ReadTx, feed: string): boolean {
  const prefix = instancePrefix(feed)
  return isTombstoned(tx, feed) || keptQuery(tx, `SELECT 1 FROM remote_sources_v2 WHERE canonical_url = ? AND governance = 'blocked'`).get(feed) !== undefined
    || (prefix !== null && keptQuery(tx, `SELECT 1 FROM remote_sources_v2 s WHERE s.governance = 'blocked' AND s.canonical_url >= ? AND s.canonical_url < ? AND ${instanceSql('s')}`).get(prefix, prefixUpperBound(prefix)) !== undefined)
}

// Bluesky's people are blocked by an id that a bridge does not give: then by the name that RSC knows with it.
function isBlockedThere(tx: ReadTx, { network, handle, profile }: FarAnswer): boolean {
  if (network === null) return false
  const name = handle?.replace(/^@/, '') ?? '', person = (network === 'bluesky' && /\/profile\/(did:[^/]+)/.exec(profile ?? '')?.[1]) || name
  return keptQuery(tx,
    `SELECT 1 FROM network_blocks b WHERE b.member_id IS NULL AND b.network = @network AND (lower(b.person) = lower(@person) OR EXISTS (SELECT 1 FROM network_answers a WHERE a.network = b.network AND a.person = b.person AND lower(a.handle) = lower(@name)))`,
  ).get({ network, person, name }) !== undefined
}

// What of a bridge's address is known here as the id of an answer, or of a copy, on that network. Ids on Mastodon belong to one server.
const bridgeKey = (address: string): string | null => {
  const there = bridged(address)
  return there && `${there.network} ${there.network === 'mastodon' ? /@([^@/]+)\//.exec(address)?.[1] ?? '' : ''} ${there.id}`
}

// Each Mastodon server numbers the same answer anew, so its address can differ: who wrote it, and the second, do not.
const written = (profile: string | null, at: string): string => `${profile} ${at.slice(0, 19)}`

// What this site has itself in the conversation: as a post, by webmention, or read on a network; also what was removed from there.
function knownIn(tx: ReadTx, items: LogicalItemDto[]): (a: FarShown) => boolean {
  const ids = JSON.stringify(items.filter((i) => i.origin === 'local').map((i) => i.id))
  const addresses = new Set([
    ...items.flatMap(addressesOf),
    ...(keptQuery(tx, `SELECT page FROM webmentions WHERE post_id IN (SELECT value FROM json_each(?))`).all(ids) as { page: string }[]).map((r) => r.page),
  ]), keys = new Set<string>()
  // Of other pages than the bridge's anybody could claim who wrote them.
  const toots = new Set((keptQuery(tx,
    `SELECT author_url AS profile, published_at AS at FROM webmentions WHERE post_id IN (SELECT value FROM json_each(@ids)) AND page LIKE 'https://brid.gy/comment/mastodon/%'
     UNION ALL SELECT profile, published_at FROM network_answers WHERE post_id IN (SELECT value FROM json_each(@ids)) AND network = 'mastodon' AND kind = 'answer'`,
  ).all({ ids }) as { profile: string | null; at: string }[]).map((r) => written(r.profile, r.at)))
  for (const r of keptQuery(tx,
    `SELECT c.network, c.server, c.url, c.remote_id AS id FROM post_copies c WHERE c.post_id IN (SELECT value FROM json_each(@ids)) AND c.network <> 'site'
     UNION ALL SELECT n.network, c.server, n.url, n.remote_id FROM network_answers n JOIN post_copies c ON c.post_id = n.post_id AND c.network = n.network WHERE n.post_id IN (SELECT value FROM json_each(@ids)) AND n.kind = 'answer'`,
  ).all({ ids }) as { network: string; server: string; url: string | null; id: string | null }[]) {
    if (r.url) addresses.add(r.url)
    if (r.id) keys.add(`${r.network} ${r.network === 'mastodon' ? r.server.replace(/^https?:\/\//, '') : ''} ${r.id}`)
  }
  return (a) => {
    if (addresses.has(a.address) || keys.has(bridgeKey(a.address) ?? '')) return true
    if (a.network !== 'mastodon' || !a.profile) return false
    const toot = written(a.profile, a.publishedAt), had = toots.has(toot)
    toots.add(toot) // told by two sites
    return had
  }
}

// In the form of the answers by webmention (webmentions/store.ts), each below what it answers. answers: the posts here that answer it. far:
// whoever wants to answer it does so where it stands.
export interface FarReply { id: string; postId: string; page: string; site: string; authorName: string; authorUrl: string | null; content: string; publishedAt: string; picture: string | null; network: FarAnswer['network']; handle: string | null; answers: string[]; far: true }

const addressesOf = (i: Pick<LogicalItemDto, 'originGuid' | 'permalink'>): string[] => [i.originGuid, i.permalink].flatMap((a) => a ?? [])
const MAX_DEPTH = 32 // of answers below each other, of which a page can hold only so many
const MAX_ABOVE = 2 // a post stands below one of them only so deep: posts can be 64 deep themselves

// `items`: the conversation as it is here, parents first.
export function farBelow(tx: ReadTx, items: LogicalItemDto[], publicUrl: string | null): FarReply[] {
  const idAt = new Map(items.flatMap((i) => addressesOf(i).map((a): [string, string] => [a, i.id])))
  const posts = [...new Set(items.filter((i) => i.origin === 'remote').flatMap(addressesOf))]
  const rows = posts.length ? (keptQuery(tx, `SELECT ${COLUMNS} FROM json_each(?) j JOIN conversation_answers a ON a.conversation = j.value ORDER BY j.key, a.published_at, a.id`).all(JSON.stringify(posts)) as FarShown[]) : []
  if (!rows.length) return []
  const us = publicUrl === null ? null : siteOf(publicUrl), isKnown = knownIn(tx, items), mayShow = visibility(tx), at = new Map<string, FarShown>()
  // Told by two: as the site of the earlier post has it.
  for (const a of rows) if (!at.has(a.address) && siteOf(a.address) !== us && mayShow(a) && !isKnown(a)) at.set(a.address, a)
  // How many it stands below, up to a post; null: too many, or round in a circle.
  const above = (a: FarShown): { depth: number; post: string } | null => {
    let p = a.parent, depth = 0
    for (; p !== null && !idAt.has(p); depth++) {
      const next = at.get(p)
      if (!next || depth === MAX_DEPTH) return null
      p = next.parent
    }
    return { depth, post: idAt.get(p ?? a.conversation) ?? idAt.get(a.conversation)! }
  }
  const answers = new Map<string, string[]>()
  for (const r of keptQuery(tx, `SELECT DISTINCT reply, answers FROM conversation_replies WHERE conversation IN (SELECT value FROM json_each(?))`).all(JSON.stringify(posts)) as { reply: string; answers: string }[]) {
    const id = idAt.get(r.reply), a = at.get(r.answers)
    if (id && a && (above(a)?.depth ?? MAX_ABOVE + 1) <= MAX_ABOVE) answers.set(r.answers, [...(answers.get(r.answers) ?? []), id])
  }
  return [...at.values()].sort((a, b) => (a.publishedAt < b.publishedAt ? -1 : 1)).map((a) => {
    const place = above(a), parent = place && a.parent !== null ? at.get(a.parent)?.id : undefined
    return {
      id: a.id, postId: parent ?? place?.post ?? idAt.get(a.conversation)!, page: a.address, site: siteOf(a.address), authorName: a.name, authorUrl: siteOf(a.profile ?? '') === us ? null : a.profile, content: a.content, publishedAt: a.publishedAt,
      picture: a.picture, network: a.network, handle: a.handle, answers: answers.get(a.address) ?? [], far: true,
    }
  })
}

// The answer that a post from there answers, while it may be seen.
export function farAnswered(tx: ReadTx, item: LogicalItemDto): FarShown | null {
  for (const reply of addressesOf(item)) {
    const found = keptQuery(tx, `SELECT ${COLUMNS} FROM conversation_replies r JOIN conversation_answers a ON a.conversation = r.conversation AND a.address = r.answers WHERE r.reply = ? LIMIT 1`).get(reply) as FarShown | undefined
    if (found && visibility(tx)(found)) return found
  }
  return null
}
