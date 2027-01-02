// Members, posts of connected sites and what comes from elsewhere, for the tests of For you.
import { expect, vi } from 'vitest'
import { createAcquisition } from '../src/logical/acquisition.ts'
import { projectForYou } from '../src/logical/projector.ts'
import { drainReconciliation } from '../src/logical/reconcile.ts'
import { makeTestApp, PUB } from './approval-helper.ts'

export type Site = Awaited<ReturnType<typeof makeTestApp>>
export const AT = '2026-12-29T00:00:00.000Z'
export const FEED = 'peer.test/users/rss.xml'
export const at = (minute: number) => new Date(Date.parse(AT) + minute * 60_000).toISOString()

export function person(raw: Site['repo']['raw'], id: string, approved = true) {
  raw.prepare(`INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt, isAnonymous) VALUES (?, ?, ?, 1, ?, ?, 0)`).run(`auth-${id}`, id, `${id}@mail.test`, AT, AT)
  raw.prepare(`INSERT INTO users (id, kind, handle, display_name, created_at, auth_user_id, approved_at) VALUES (?, 'local', ?, ?, ?, ?, ?)`).run(id, id, id, AT, `auth-${id}`, approved ? AT : null)
}
export async function site() {
  const t = await makeTestApp()
  person(t.repo.raw, 'paul'); person(t.repo.raw, 'ann')
  return t
}
export async function write(t: Site, author: string, content: string, minute: number, replyToId: string | null = null) {
  return t.store.createLocalPost({ author: (await t.repo.getUser(author))!, content, replyToId, now: at(minute), publicUrl: PUB }).id
}

// Posts of a connected site, through the real fetching and joining.
export interface Incoming { id: string; text: string; replyTo?: string; date?: string; link?: string }
export async function receive(t: Site, minute: number, items: Incoming[], feed = FEED) {
  const { raw } = t.repo
  const host = feed.split('/')[0]
  raw.prepare(`INSERT OR IGNORE INTO remote_sources_v2 (id, canonical_url, attribution_mode, operation, governance, provenance, created_at) VALUES (?, ?, 'aggregate', 'enabled', 'allowed', 'admin_federation', ?)`).run(feed, `https://${feed}`, AT)
  raw.prepare(`INSERT OR IGNORE INTO federation_relationships_v2 (source_id, status, created_at, updated_at) VALUES (?, 'approved', ?, ?)`).run(feed, AT, AT)
  raw.prepare(`INSERT OR IGNORE INTO peer_sites (origin, mutual_at) VALUES (?, ?)`).run(`https://${host}`, AT)
  const xml = `<rss version="2.0" xmlns:source="http://source.scripting.com/"><channel><title>Peer</title>${items.map((i) => `<item>
    <guid>https://${host}/post/${i.id}</guid><link>${i.link ?? `https://${host}/post/${i.id}`}</link><pubDate>${new Date(i.date ?? at(minute)).toUTCString()}</pubDate>
    <description>${i.text.replaceAll('<', '&lt;')}</description>${i.replyTo ? `<source:inReplyTo>${PUB}/post/${i.replyTo}</source:inReplyTo>` : ''}</item>`).join('')}</channel></rss>`
  const engine = createAcquisition({ db: t.db, lookupFn: async () => [{ address: '93.184.216.34' }], fetchFn: (async () => new Response(xml)) as unknown as typeof fetch })
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(at(minute)) })
  expect(await engine.acquireSource(feed, { kind: 'scheduled' }, undefined)).toMatchObject({ outcome: 'parsed' })
  drainReconciliation({ store: t.store, now: () => at(minute) })
  vi.useRealTimers()
}
export const naming = (handle: string) => `<a href="${PUB}/u/${handle}">@${handle}</a>`
export const itemId = (t: Site, id: string) => t.repo.raw.prepare(`SELECT logical_item_id FROM logical_identity_keys_v2 WHERE kind = 'permalink' AND key = ?`).pluck().get(`https://peer.test/post/${id}`) as string

export const page = (t: Site, userId = 'paul', before: string | null = null, limit = 30) => t.db.read((tx) => projectForYou(tx, { userId, before, limit }))
export const seen = (t: Site, minute: number, userId = 'paul') => t.store.markForYouSeen({ userId, asOf: at(minute), now: at(10_000) })

// Answers from Mastodon, as reading them stores them.
export function there(t: Site, postId: string, id: string, minute: number, parentId: string | null = null) {
  t.repo.raw.prepare(`INSERT INTO network_answers (id, post_id, network, kind, remote_id, parent_id, person, name, handle, profile, text, url, published_at, state, changed_at)
    VALUES (@id, @postId, 'mastodon', 'answer', @id, @parentId, 'mia@m.test', 'Mia', 'mia@m.test', 'https://m.test/@mia', 'hm', 'https://m.test/1', @at, 'shown', @at)`).run({ id, postId, parentId, at: at(minute) })
}

// What another website sent, as the worker stores it.
export function interaction(t: Site, postId: string, id: string, minute: number, over: { kind?: string; site?: string; state?: string } = {}) {
  const { kind = 'reply', site = 'micro.test', state = 'shown' } = over
  const page = `https://${site}/${id}`
  t.repo.raw.prepare(`INSERT INTO webmentions (id, post_id, source, page, site, kind, author_name, author_url, content, published_at, changed_at, state) VALUES (?, ?, ?, ?, ?, ?, 'Greg', '', '<p>maybe later</p>', ?, ?, ?)`)
    .run(id, postId, page, page, site, kind, at(minute), at(minute), state)
}
