// A member's channels: where they sort the feeds, people and tags they follow. A channel belongs to the follow, never to the
// feed, and only its owner hears of it (plan 2027-01-01-channels).
import { randomBytes, randomUUID } from 'node:crypto'
import { DomainError } from '../domain/types.ts'
import type { ReadTx, WriteTx } from './database.ts'
import { isPersonsFeed } from './person-of.ts'

export const PEOPLE = 'people' // everybody one follows; always there
export const FEEDS = 'feeds' // whatever is in no other; always there, also without a row
const FIRST_NAME = 'Feeds'
const MAX_NAME = 60, MAX_CHANNELS = 100

// opml: the key in the address of its OPML feed, if it has one. Whoever knows it can read that feed. isPublic: it stands on the member's profile.
export interface Channel { id: string; name: string; kind: 'people' | 'feeds' | 'own'; opml?: string; isPublic?: true }
export type FollowKind = 'feed' | 'person' | 'tag'
// ref: the id of the feed or of the member, or the key of a followed tag. since: when it was followed. isPerson: a member here or of a
// connected site. waiting: a feed an admin has not let in yet.
export interface Followed { kind: FollowKind; ref: string; since: string; isPerson: boolean; waiting: boolean; channels: string[] }

export const tagRef = (t: { tag: string; authorId: string | null; publisherId: string | null }): string => `${t.tag} ${t.authorId ?? ''} ${t.publisherId ?? ''}`

const rowsOf = (tx: ReadTx, userId: string) =>
  tx.prepare(`SELECT id, name, place FROM channels WHERE user_id = ? ORDER BY place, rowid`).all(userId) as { id: string; name: string; place: number }[]

// In their order, People first.
export function channelsOf(tx: ReadTx, userId: string): Channel[] {
  const rows = rowsOf(tx, userId), own = rows.map(({ id, name }): Channel => ({ id, name, kind: id === FEEDS ? 'feeds' : 'own' }))
  if (!rows.some((r) => r.id === FEEDS)) own.unshift({ id: FEEDS, name: FIRST_NAME, kind: 'feeds' })
  const opml = new Map((tx.prepare(`SELECT channel_id AS id, key, is_public AS isPublic FROM channel_opml WHERE user_id = ?`).all(userId) as { id: string; key: string; isPublic: number }[]).map((o) => [o.id, o]))
  return [{ id: PEOPLE, name: 'People', kind: 'people' } as Channel, ...own].map((c) => {
    const o = opml.get(c.id)
    return o ? { ...c, opml: o.key, ...(o.isPublic && { isPublic: true as const }) } : c
  })
}

// All that somebody follows, and where it is. Asks about every feed whether it is a person's: once for each request.
export function contentsOf(tx: ReadTx, userId: string): Followed[] {
  const links = new Map<string, string[]>()
  for (const l of tx.prepare(`SELECT channel_id AS id, kind, ref FROM channel_links WHERE user_id = ?`).all(userId) as { id: string; kind: string; ref: string }[]) {
    links.set(`${l.kind} ${l.ref}`, [...(links.get(`${l.kind} ${l.ref}`) ?? []), l.id])
  }
  const placed = (kind: FollowKind, ref: string, since: string, isPerson = false, waiting = false): Followed => {
    const own = links.get(`${kind} ${ref}`) ?? []
    return { kind, ref, since, isPerson, waiting, channels: isPerson ? [PEOPLE, ...own] : own.length ? own : [FEEDS] }
  }
  const people = tx.prepare(`SELECT followed_id AS ref, created_at AS since FROM follows WHERE follower_id = ? ORDER BY created_at`).all(userId) as { ref: string; since: string }[]
  const feeds = tx.prepare(
    `SELECT s.source_id AS ref, s.created_at AS since, s.state, r.canonical_url AS url FROM source_subscriptions_v2 s JOIN remote_sources_v2 r ON r.id = s.source_id WHERE s.owner_id = ? ORDER BY s.created_at`,
  ).all(userId) as { ref: string; since: string; state: string; url: string }[]
  const tags = tx.prepare(`SELECT tag, author_id AS authorId, publisher_id AS publisherId, created_at AS since FROM tag_follows WHERE user_id = ? ORDER BY tag, created_at`).all(userId) as { tag: string; authorId: string | null; publisherId: string | null; since: string }[]
  return [
    ...people.map((p) => placed('person', p.ref, p.since, true)),
    ...feeds.map((f) => placed('feed', f.ref, f.since, isPersonsFeed(tx, f.url), f.state !== 'active')),
    ...tags.map((t) => placed('tag', tagRef(t), t.since)),
  ]
}

// ---- changing them ----

function goodName(tx: ReadTx, userId: string, typed: string, except?: string): string {
  const name = typed.replace(/\s+/g, ' ').trim()
  if (!name || [...name].length > MAX_NAME) throw new DomainError(`A channel needs a name of at most ${MAX_NAME} characters.`)
  if (channelsOf(tx, userId).some((c) => c.id !== except && c.name.toLowerCase() === name.toLowerCase())) throw new DomainError('You have a channel with that name.')
  return name
}
// The first one gets its row when something about it is kept.
function settle(tx: WriteTx, userId: string): void {
  if (!rowsOf(tx, userId).some((r) => r.id === FEEDS)) tx.prepare(`INSERT INTO channels (user_id, id, name, place) VALUES (?, ?, ?, (SELECT ifnull(min(place), 1) - 1 FROM channels WHERE user_id = ?))`).run(userId, FEEDS, FIRST_NAME, userId)
}

export function addChannel(tx: WriteTx, userId: string, typed: string): Channel {
  const name = goodName(tx, userId, typed)
  settle(tx, userId)
  if (rowsOf(tx, userId).length >= MAX_CHANNELS) throw new DomainError(`You have ${MAX_CHANNELS} channels already.`)
  const id = randomUUID()
  tx.prepare(`INSERT INTO channels (user_id, id, name, place) VALUES (?, ?, ?, (SELECT max(place) + 1 FROM channels WHERE user_id = ?))`).run(userId, id, name, userId)
  return { id, name, kind: 'own' }
}

// Null: there is no such channel of this member, or its name is not theirs to choose.
export function renameChannel(tx: WriteTx, userId: string, id: string, typed: string): Channel | null {
  const channel = channelsOf(tx, userId).find((c) => c.id === id && c.id !== PEOPLE)
  if (!channel) return null
  const name = goodName(tx, userId, typed, id)
  settle(tx, userId)
  tx.prepare(`UPDATE channels SET name = ? WHERE user_id = ? AND id = ?`).run(name, userId, id)
  return { ...channel, name }
}

// What was only in it is in the first one then.
export function deleteChannel(tx: WriteTx, userId: string, id: string): boolean {
  if (id === FEEDS || tx.prepare(`DELETE FROM channels WHERE user_id = ? AND id = ?`).run(userId, id).changes === 0) return false
  tx.prepare(`DELETE FROM channel_links WHERE user_id = ? AND channel_id = ?`).run(userId, id)
  tx.prepare(`DELETE FROM channel_opml WHERE user_id = ? AND channel_id = ?`).run(userId, id)
  return true
}

// ---- its OPML feed ----

const freshKey = (): string => randomBytes(16).toString('base64url')
const has = (tx: ReadTx, userId: string, id: string): boolean => channelsOf(tx, userId).some((c) => c.id === id)

// The first address, or another one: the old one ends.
export function newAddress(tx: WriteTx, userId: string, id: string): boolean {
  if (!has(tx, userId, id)) return false
  tx.prepare(`INSERT INTO channel_opml (user_id, channel_id, key) VALUES (?, ?, ?) ON CONFLICT (user_id, channel_id) DO UPDATE SET key = excluded.key`).run(userId, id, freshKey())
  return true
}
// Private again: everybody may know the address by now, so it ends. People are on the profile anyway.
export function setPublic(tx: WriteTx, userId: string, id: string, on: boolean): boolean {
  if (id === PEOPLE || !has(tx, userId, id)) return false
  if (on) tx.prepare(`INSERT INTO channel_opml (user_id, channel_id, key, is_public) VALUES (?, ?, ?, 1) ON CONFLICT (user_id, channel_id) DO UPDATE SET is_public = 1`).run(userId, id, freshKey())
  else tx.prepare(`UPDATE channel_opml SET is_public = 0, key = ? WHERE user_id = ? AND channel_id = ? AND is_public = 1`).run(freshKey(), userId, id)
  return true
}

// Only those named change places, among the places they have (https://indieweb.org/Microsub-spec#Order_Algorithm).
export function orderChannels(tx: WriteTx, userId: string, ids: string[]): void {
  settle(tx, userId)
  const rows = rowsOf(tx, userId).map((r) => r.id), wanted = [...new Set(ids)].filter((id) => rows.includes(id))
  let next = 0
  const order = rows.map((id) => (wanted.includes(id) ? wanted[next++] : id))
  const put = tx.prepare(`UPDATE channels SET place = ? WHERE user_id = ? AND id = ?`)
  order.forEach((id, place) => put.run(place, userId, id))
}

// In these channels and no others. In none: in the first one, or only in People. False: one does not follow it.
export function setLinks(tx: WriteTx, userId: string, kind: FollowKind, ref: string, channels: string[]): boolean {
  const followed = contentsOf(tx, userId).find((f) => f.kind === kind && f.ref === ref)
  if (!followed) return false
  const mine = channelsOf(tx, userId).filter((c) => c.kind !== 'people').map((c) => c.id), chosen = mine.filter((id) => channels.includes(id))
  forgetLinks(tx, userId, kind, ref)
  // In the first one without a row, unless it is in others too, or a person: who is always somewhere.
  if (!followed.isPerson && chosen.length === 1 && chosen[0] === FEEDS) return true
  const put = tx.prepare(`INSERT INTO channel_links (user_id, channel_id, kind, ref) VALUES (?, ?, ?, ?)`)
  for (const id of chosen) put.run(userId, id, kind, ref)
  return true
}

// Many feeds into one channel, or out of it. What stood in the first one only because it was in no other leaves it with this.
// Out of its last one a feed is in the first one again. Answers how many moved; null: there is no such channel to choose.
export function sortFeeds(tx: WriteTx, userId: string, id: string, refs: string[], on: boolean): number | null {
  if (id === PEOPLE || !has(tx, userId, id)) return null
  const wanted = new Set(refs), put = tx.prepare(`INSERT OR IGNORE INTO channel_links (user_id, channel_id, kind, ref) VALUES (?, ?, 'feed', ?)`)
  const out = tx.prepare(`DELETE FROM channel_links WHERE user_id = ? AND channel_id = ? AND kind = 'feed' AND ref = ?`)
  const count = tx.prepare(`SELECT count(*) FROM channel_links WHERE user_id = ? AND kind = 'feed' AND ref = ?`).pluck()
  const inIt = () => contentsOf(tx, userId).filter((f) => f.kind === 'feed' && f.channels.includes(id)).length, before = inIt()
  for (const f of contentsOf(tx, userId)) {
    if (f.kind !== 'feed' || !wanted.has(f.ref)) continue
    if (on) put.run(userId, id, f.ref)
    else out.run(userId, id, f.ref)
    // Only in the first one: without a row, as setLinks leaves it.
    if (!f.isPerson && count.get(userId, f.ref) === 1) out.run(userId, FEEDS, f.ref)
  }
  return Math.abs(inIt() - before)
}

// Where the form for a new follow said. It always names a channel, the first one if nobody chose: a person is in People and needs none for that.
// The form sent again changes nothing that was chosen since.
export function placeNew(tx: WriteTx, userId: string, kind: FollowKind, ref: string, channels: string[]): void {
  const placed = tx.prepare(`SELECT 1 FROM channel_links WHERE user_id = ? AND kind = ? AND ref = ? LIMIT 1`).get(userId, kind, ref)
  const isPerson = contentsOf(tx, userId).find((f) => f.kind === kind && f.ref === ref)?.isPerson
  if (!placed && !(isPerson && channels.every((id) => id === FEEDS))) setLinks(tx, userId, kind, ref, channels)
}

// Unfollowed: following it again begins anew.
export function forgetLinks(tx: WriteTx, userId: string, kind: FollowKind, ref: string): void {
  tx.prepare(`DELETE FROM channel_links WHERE user_id = ? AND kind = ? AND ref = ?`).run(userId, kind, ref)
}
