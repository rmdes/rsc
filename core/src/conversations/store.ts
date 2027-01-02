// The answers that connected sites tell of their own posts (told.ts there), and which of them are shown here. They stand only in the
// conversation: in no timeline, feed, number or For you.
import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import { decodeEntities } from '@rsc/render/src/plaintext.ts'
import type { LogicalItemDto } from '../logical/types.ts'
import { keptQuery, type ReadTx, type WriteTx } from '../logical/database.ts'
import { approvedInstanceFor } from '../logical/membership.ts'
import { bridged } from '../webmentions/bridged.ts'
import { authorKey, decide, siteOf, type Rule } from '../webmentions/rules.ts'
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
const allowed = (tx: ReadTx, address: string): boolean => approvedInstanceFor(tx, address)?.governance === 'allowed'

// What a feed that was just read says of its posts: the mark of the answers that are no posts. Only of a connected site, only of its own
// posts, and only by RSC's own attribute, so nothing is ever asked of other software.
export function noteConversations(tx: WriteTx, feedUrl: string, doc: string, now: string): void {
  const marked = doc.includes('rsc:version="')
  if (!marked && tx.prepare(`SELECT 1 FROM conversations LIMIT 1`).get() === undefined) return
  if (!allowed(tx, feedUrl)) return
  const { origin } = new URL(feedUrl)
  const known = tx.prepare(`SELECT version FROM conversations WHERE address = ?`).pluck()
  const put = tx.prepare(
    `INSERT INTO conversations (address, feed_url, version, due_at) VALUES (@address, @feed, @version, @now)
     ON CONFLICT (address) DO UPDATE SET feed_url = excluded.feed_url, version = excluded.version, due_at = excluded.due_at, attempts = 0`,
  )
  for (const item of withoutTexts(doc).split(/<\/item\s*>/).slice(0, -1)) {
    const guid = /<guid(?:\s[^<>]*)?>([^<]*)<\/guid>/.exec(item), address = guid && decodeEntities(guid[1]).trim()
    const id = address?.startsWith(`${origin}/post/`) ? /^[\w-]{1,64}$/.exec(address.slice(origin.length + 6))?.[0] : undefined
    if (!id) continue
    const comments = /<source:comments\s[^<>]*>/.exec(item)?.[0] ?? ''
    const version = /\srsc:version="([\w-]{1,64})"/.exec(comments)?.[1] ?? '', had = known.get(address) as string | undefined
    // Without the mark there are none any more.
    if (had === undefined ? version : version !== had) put.run({ address, feed: `${origin}/post/${id}/comments.xml`, version, now })
  }
}

export class ConversationStore {
  private raw: Database.Database
  constructor(raw: Database.Database) {
    this.raw = raw
  }

  next(now: string): ConversationJob | undefined {
    return this.raw.prepare(`SELECT address, feed_url AS feedUrl, version, attempts FROM conversations WHERE due_at <= ? ORDER BY due_at LIMIT 1`).get(now) as ConversationJob | undefined
  }

  // Of a site that is connected no more, or blocked: nothing is asked, and nothing of it is kept.
  isConnected(address: string): boolean {
    return allowed(this.raw, address)
  }

  forget(address: string): void {
    this.raw.prepare(`DELETE FROM conversations WHERE address = ?`).run(address)
  }

  putOff(job: ConversationJob, now: string, until?: string): void {
    // Ten minutes, then twice as long each time, at most a day.
    this.raw.prepare(`UPDATE conversations SET due_at = @due, attempts = attempts + @again WHERE address = @address AND version = @version`)
      .run({ address: job.address, version: job.version, again: until ? 0 : 1, due: until ?? plus(now, Math.min(DAY_MS, 10 * MINUTE_MS * 2 ** Math.min(job.attempts, 10))) })
  }

  // What is no longer there goes. What an admin hid stays hidden, also when it goes and comes back. Read again each day while there is
  // anything: the post may have left the feed that would say so.
  save(job: ConversationJob, found: Conversation, now: string): void {
    this.raw.transaction(() => {
      const { address } = job
      if (this.raw.prepare(`SELECT 1 FROM conversations WHERE address = ? AND version = ?`).get(address, job.version) === undefined) return // said anew meanwhile
      this.raw.prepare(`DELETE FROM conversation_answers WHERE conversation = ? AND hidden = 0 AND address NOT IN (SELECT value FROM json_each(?))`).run(address, JSON.stringify(found.answers.map((a) => a.address)))
      const put = this.raw.prepare(
        `INSERT INTO conversation_answers (id, conversation, address, parent, name, network, handle, profile, picture, feed, content, published_at)
         VALUES (@id, @conversation, @address, @parent, @name, @network, @handle, @profile, @picture, @feed, @content, @publishedAt)
         ON CONFLICT (conversation, address) DO UPDATE SET parent = excluded.parent, name = excluded.name, network = excluded.network, handle = excluded.handle, profile = excluded.profile,
           picture = excluded.picture, feed = excluded.feed, content = excluded.content, published_at = excluded.published_at`,
      )
      for (const a of found.answers) put.run({ ...a, id: randomUUID(), conversation: address })
      this.raw.prepare(`DELETE FROM conversation_replies WHERE conversation = ?`).run(address)
      for (const [reply, answers] of found.replies) this.raw.prepare(`INSERT OR IGNORE INTO conversation_replies (conversation, reply, answers) VALUES (?, ?, ?)`).run(address, reply, answers)
      // Without any left it is forgotten, unless an admin hid one, which has to be remembered.
      const left = found.answers.length || this.raw.prepare(`DELETE FROM conversations WHERE address = ? AND NOT EXISTS (SELECT 1 FROM conversation_answers WHERE conversation = conversations.address)`).run(address).changes === 0
      if (left) this.raw.prepare(`UPDATE conversations SET attempts = 0, due_at = ? WHERE address = ?`).run(job.version ? plus(now, DAY_MS) : NEVER, address)
    }).immediate()
  }

  // By an admin, for everybody.
  hide(id: string, hidden: boolean): boolean {
    return this.raw.prepare(`UPDATE conversation_answers SET hidden = ? WHERE id = ?`).run(Number(hidden), id).changes > 0
  }

  hiddenOnes(): { id: string; name: string; address: string; content: string; conversation: string; post: string | null }[] {
    const rows = this.raw.prepare(`SELECT id, name, address, content, conversation FROM conversation_answers WHERE hidden = 1 ORDER BY published_at DESC, id LIMIT 200`).all() as { id: string; name: string; address: string; content: string; conversation: string }[]
    return rows.map((r) => ({ ...r, post: itemsAt(this.raw, r.conversation)[0] ?? null }))
  }
}

// ---- what is shown ----

// Below these posts, by their addresses, oldest first and each once. Left out: what RSC has itself, as a post, by webmention or read on a
// network, also where it was removed; and whoever an admin has blocked, in any of the three ways.
export function shownIn(tx: ReadTx, addresses: string[], publicUrl: string | null): FarShown[] {
  const rows = keptQuery(tx,
    `SELECT a.id, a.conversation, a.address, a.parent, a.name, a.network, a.handle, a.profile, a.picture, a.feed, a.content, a.published_at AS publishedAt
     FROM conversation_answers a WHERE a.conversation IN (SELECT value FROM json_each(?)) AND a.hidden = 0 ORDER BY a.published_at, a.id`,
  ).all(JSON.stringify(addresses)) as FarShown[]
  if (!rows.length) return []
  const sites = new Map<string, boolean>(), us = publicUrl === null ? null : siteOf(publicUrl), seen = new Set<string>()
  const rules = (keptQuery(tx, `SELECT 1 AS byAdmin, action, covers, site, author_url AS authorUrl FROM webmention_rules WHERE owner_id IS NULL AND action = 'block'`).all() as Rule[])
  return rows.filter((a) => {
    const { origin } = new URL(a.conversation), site = siteOf(a.address)
    if (!sites.has(origin)) sites.set(origin, allowed(tx, a.conversation))
    if (!sites.get(origin) || seen.has(a.address) || site === us || isHere(tx, a) || decide({ site, authorUrl: authorKey(a.profile) }, 'accept', rules) === 'drop' || isBlocked(tx, a)) return false
    return !!seen.add(a.address)
  })
}

const isHere = (tx: ReadTx, { address }: FarAnswer): boolean => {
  if (itemsAt(tx, address).length || keptQuery(tx, `SELECT 1 FROM logical_identity_keys_v2 WHERE kind LIKE 'guid:%' AND key = ? LIMIT 1`).get(address)) return true
  const there = bridged(address)
  return keptQuery(tx,
    `SELECT 1 WHERE EXISTS (SELECT 1 FROM network_answers WHERE url = @address) OR EXISTS (SELECT 1 FROM post_copies WHERE url = @address) OR EXISTS (SELECT 1 FROM webmentions WHERE page = @address)
       OR (@id IS NOT NULL AND (EXISTS (SELECT 1 FROM post_copies c JOIN network_answers n ON n.post_id = c.post_id AND n.network = c.network WHERE c.network = @network AND n.kind = 'answer' AND n.remote_id = @id AND (c.network = 'bluesky' OR instr(@address, '@' || substr(c.server, 9) || '/') > 0))
         OR EXISTS (SELECT 1 FROM post_copies c WHERE c.network = @network AND c.remote_id = @id AND (c.network = 'bluesky' OR instr(@address, '@' || substr(c.server, 9) || '/') > 0))))`,
  ).get({ address, id: there?.id ?? null, network: there?.network ?? null }) !== undefined
}

const isBlocked = (tx: ReadTx, { network, handle, profile, feed }: FarAnswer): boolean => {
  const person = network === 'bluesky' ? /\/profile\/(did:[^/]+)/.exec(profile ?? '')?.[1] : handle?.replace(/^@/, '').toLowerCase()
  return (network !== null && person !== undefined && keptQuery(tx, `SELECT 1 FROM network_blocks WHERE member_id IS NULL AND network = ? AND lower(person) = lower(?)`).get(network, person) !== undefined)
    || (feed !== null && keptQuery(tx, `SELECT 1 FROM remote_sources_v2 WHERE canonical_url = ? AND governance = 'blocked'`).get(feed) !== undefined)
}

// In the form of the answers by webmention (webmentions/store.ts), each below what it answers. answers: the posts here that answer it. far:
// whoever wants to answer it does so where it stands.
export interface FarReply { id: string; postId: string; page: string; site: string; authorName: string; authorUrl: string | null; content: string; publishedAt: string; picture: string | null; network: FarAnswer['network']; handle: string | null; answers: string[]; far: true }

const addressesOf = (i: Pick<LogicalItemDto, 'originGuid' | 'permalink'>): string[] => [i.originGuid, i.permalink].flatMap((a) => a ?? [])

export function farBelow(tx: ReadTx, items: LogicalItemDto[], publicUrl: string | null): FarReply[] {
  const idAt = new Map(items.flatMap((i) => addressesOf(i).map((a): [string, string] => [a, i.id])))
  const posts = items.filter((i) => i.origin === 'remote').flatMap(addressesOf), shown = posts.length ? shownIn(tx, [...new Set(posts)], publicUrl) : []
  if (!shown.length) return []
  const at = new Map(shown.map((a) => [a.address, a])), answers = new Map<string, string[]>()
  for (const r of keptQuery(tx, `SELECT DISTINCT reply, answers FROM conversation_replies WHERE reply IN (SELECT value FROM json_each(?))`).all(JSON.stringify([...idAt.keys()])) as { reply: string; answers: string }[]) {
    if (at.has(r.answers)) answers.set(r.answers, [...new Set([...(answers.get(r.answers) ?? []), idAt.get(r.reply)!])])
  }
  // Two that say they answer each other would hang in the air: then the post itself.
  const parentOf = (a: FarShown): string => {
    const seen = new Set([a.address])
    for (let p = a.parent; p !== null && !idAt.has(p); p = at.get(p)!.parent) if (!at.has(p) || seen.has(p) || !seen.add(p)) return idAt.get(a.conversation)!
    return a.parent === null ? idAt.get(a.conversation)! : idAt.get(a.parent) ?? at.get(a.parent)!.id
  }
  return shown.map((a) => ({
    id: a.id, postId: parentOf(a), page: a.address, site: siteOf(a.address), authorName: a.name, authorUrl: a.profile, content: a.content, publishedAt: a.publishedAt,
    picture: a.picture, network: a.network, handle: a.handle, answers: answers.get(a.address) ?? [], far: true,
  }))
}

// The answer that a post from there answers, while it is shown.
export function farAnswered(tx: ReadTx, item: LogicalItemDto, publicUrl: string | null): FarShown | null {
  for (const reply of addressesOf(item)) {
    const row = keptQuery(tx, `SELECT conversation, answers FROM conversation_replies WHERE reply = ? LIMIT 1`).get(reply) as { conversation: string; answers: string } | undefined
    const found = row && shownIn(tx, [row.conversation], publicUrl).find((a) => a.address === row.answers)
    if (found) return found
  }
  return null
}
