import { test, expect } from 'vitest'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSqliteRepository } from '../src/storage/sqlite.ts'
import { NetworkStore } from '../src/networks/store.ts'
import { browserOf } from '../src/networks/keys.ts'
import type { Network } from '../src/networks/types.ts'
import { makeTestApp, PUB } from './approval-helper.ts'

const T = '2026-12-30T00:00:00.000Z'
const unlockKey = () => randomBytes(32).toString('base64url')
const SENT = { ok: { remoteId: '7', url: 'https://m.example/@ann/7' } }

async function setup() {
  const t = await makeTestApp()
  const raw = t.repo.raw
  const net = new NetworkStore(raw)
  const person = async (name: string) => {
    const { user } = await t.me(await t.register(`${name}@x.test`))
    t.repo.people.stampApproved(user.id, T)
    return user
  }
  const ann = await person('ann')
  const publish = (author = ann) => t.store.createLocalPost({ author: { ...author, kind: 'local', feedUrl: null, createdAt: T, authUserId: null }, content: 'hi', replyToId: null, now: T, publicUrl: PUB }).id
  const remove = (postId: string) => t.store.deleteLocalPost({ postId, actor: { kind: 'author' }, now: T })
  const unlock = unlockKey()
  const link = (network: Network, over: { memberId?: string; accountId?: string; server?: string } = {}) =>
    ({ memberId: ann.id, network, accountId: 'acc-1', address: '@ann@m.example', server: 'https://m.example', limit: 500, ...over })
  const connect = (network: Network = 'mastodon', key = unlock, over = {}, keys: Record<string, unknown> = { token: 'tok-1' }) => net.put(key, link(network, over), keys)
  const session = (network: Network = 'mastodon', key = unlock, memberId = ann.id) => net.openSession(memberId, network, key)
  const begin = (postId: string, networks: Network[] = ['mastodon'], over: { memberId?: string; browser?: string; form?: string } = {}) =>
    net.begin({ postId, memberId: ann.id, browser: browserOf(unlock, ann.id), form: randomUUID(), networks, replyTo: null, answers: null, ...over })
  const claim = (postId: string, again = false) => net.claim(postId, session()!.link, again)
  // A post whose copy ended this way.
  const ended = (outcome: Parameters<NetworkStore['settle']>[2]) => {
    const post = publish()
    begin(post)
    claim(post)
    net.settle(post, 'mastodon', outcome, T)
    return post
  }
  const state = (postId: string) => net.copiesOf(postId).map((c) => [c.network, c.state])
  return { ...t, raw, net, person, ann, publish, remove, unlock, link, connect, session, begin, claim, ended, state }
}

test('a connection belongs to one browser, and its keys open only there', async () => {
  const s = await setup()
  const second = unlockKey()
  expect(s.connect()).toBe(true)
  expect(s.connect('bluesky', second)).toBe(true)
  const [here, there] = [s.unlock, second].map((k) => browserOf(k, s.ann.id))
  expect(s.net.mine(s.ann.id, here)).toEqual([{ ...s.link('mastodon'), browser: here, ticked: false }])
  expect(s.net.elsewhere(s.ann.id, here)).toEqual([{ network: 'bluesky', address: '@ann@m.example' }])
  expect(s.net.elsewhere(s.ann.id, there)).toEqual([{ network: 'mastodon', address: '@ann@m.example' }])
  expect(s.session()).toMatchObject({ link: { network: 'mastodon', browser: here }, keys: { token: 'tok-1' } })
  expect([s.session('mastodon', second), s.session('bluesky'), s.session('mastodon', ''), s.session('mastodon', unlockKey())]).toEqual([null, null, null, null])
  s.raw.prepare(`UPDATE network_links SET sealed = zeroblob(60) WHERE network = 'mastodon'`).run()
  expect(s.session()).toBeNull()
})

test('a second browser adds the same account only; another one needs a disconnect first', async () => {
  const s = await setup()
  const second = unlockKey()
  s.connect()
  expect(s.connect('mastodon', second, { accountId: 'acc-2' })).toBe(false)
  expect(s.connect('mastodon', second, { server: 'https://other.example' })).toBe(false) // the same number at another server
  expect(s.connect('mastodon', s.unlock, { accountId: 'acc-2' })).toBe(false) // also in this browser
  expect(s.connect('mastodon', second)).toBe(true)
  s.net.drop(s.ann.id, 'mastodon')
  expect([s.session(), s.session('mastodon', second)]).toEqual([null, null])
  expect(s.connect('mastodon', second, { accountId: 'acc-2' })).toBe(true)
  // An account on Bluesky may move to another server.
  s.connect('bluesky')
  expect(s.connect('bluesky', second, { server: 'https://pds.example' })).toBe(true)
})

test('only visible registered members connect, open and send', async () => {
  const s = await setup()
  s.connect()
  const post = s.publish()
  s.begin(post)
  const link = s.session()!.link
  const guest = (await s.me(await s.guest())).user
  expect(s.connect('mastodon', s.unlock, { memberId: guest.id })).toBe(false)
  s.raw.prepare(`UPDATE users SET approved_at = NULL WHERE id = ?`).run(s.ann.id)
  expect(s.connect()).toBe(false)
  expect(s.session()).toBeNull()
  expect(s.net.mine(s.ann.id, link.browser)).toEqual([])
  expect(s.begin(s.publish())).toEqual([])
  expect(s.net.claim(post, link)).toBeUndefined()
})

test('the last ticks are remembered for each browser, also when connecting again', async () => {
  const s = await setup()
  const second = unlockKey()
  s.connect(); s.connect('bluesky'); s.connect('mastodon', second)
  const ticks = (key: string) => s.net.mine(s.ann.id, browserOf(key, s.ann.id)).filter((l) => l.ticked).map((l) => l.network)
  s.net.tick(s.ann.id, browserOf(s.unlock, s.ann.id), ['mastodon'])
  s.connect()
  expect([ticks(s.unlock), ticks(second)]).toEqual([['mastodon'], []])
  s.net.tick(s.ann.id, browserOf(s.unlock, s.ann.id), ['bluesky'])
  expect(ticks(s.unlock)).toEqual(['bluesky'])
})

test('new keys are sealed again, and every open session reads the newest', async () => {
  const s = await setup()
  s.connect()
  const [a, b] = [s.session()!, s.session()!]
  a.save({ token: 'tok-2' })
  expect([a.keys, b.keys, s.session()!.keys]).toEqual([{ token: 'tok-2' }, { token: 'tok-2' }, { token: 'tok-2' }])
})

test('an old session neither overwrites nor deletes a new connection, and brings none back', async () => {
  const s = await setup()
  s.connect()
  const [saves, ends] = [s.session()!, s.session()!]
  s.connect('mastodon', s.unlock, {}, { token: 'new' })
  saves.save({ token: 'old' })
  ends.over()
  expect(s.session()?.keys).toEqual({ token: 'new' })
  const last = s.session()!
  s.net.drop(s.ann.id, 'mastodon')
  last.save({ token: 'later' })
  expect(s.session()).toBeNull()
  expect(last.keys).toEqual({ token: 'later' }) // still there for giving the access back
})

test('a session never gets the keys of an account connected after it, not even the same number elsewhere', async () => {
  const s = await setup()
  for (const other of [{ accountId: 'acc-2' }, { server: 'https://other.example' }]) {
    s.connect('mastodon', s.unlock, {}, { token: 'old' })
    const old = s.session()!
    s.net.drop(s.ann.id, 'mastodon')
    s.connect('mastodon', s.unlock, other, { token: 'new' })
    expect(old.keys).toEqual({ token: 'old' })
    old.save({ token: 'later' })
    old.over()
    expect(s.session()?.keys).toEqual({ token: 'new' })
    s.net.drop(s.ann.id, 'mastodon')
  }
})

test('when the network ends the access, only this browser\'s row goes', async () => {
  const s = await setup()
  const second = unlockKey()
  s.connect(); s.connect('mastodon', second)
  s.session()!.over()
  expect(s.session()).toBeNull()
  expect(s.session('mastodon', second)).not.toBeNull()
})

test('nothing opened is in the database: not the keys, not the cookie', async () => {
  const s = await setup()
  s.connect('mastodon', s.unlock, {}, { token: 'SECRET-ONE', clientSecret: 'SECRET-TWO' })
  s.session()!.save({ token: 'SECRET-THREE' })
  s.ended(SENT)
  s.ended({ unclear: 'no answer' })
  s.net.drop(s.ann.id, 'mastodon')
  s.connect('bluesky', s.unlock, {}, { token: 'SECRET-FOUR' })
  const dump = s.raw.serialize()
  expect(dump.includes('@ann@m.example')).toBe(true) // the search finds what is there
  for (const secret of ['SECRET', s.unlock, Buffer.from(s.unlock, 'base64url')]) expect(dump.includes(secret)).toBe(false)
})

test('a copy begins only for the member\'s own post and what this browser is connected to', async () => {
  const s = await setup()
  s.connect()
  const bob = await s.person('bob')
  const post = s.publish()
  expect(s.begin(s.publish(bob))).toEqual([])
  expect(s.begin('nothing')).toEqual([])
  expect(s.begin(post, ['mastodon'], { browser: browserOf(unlockKey(), s.ann.id) })).toEqual([])
  expect(s.begin(post, ['mastodon', 'bluesky'])).toEqual(['mastodon'])
  expect(s.net.copiesOf(post)).toEqual([{
    postId: post, network: 'mastodon', memberId: s.ann.id, accountId: 'acc-1', server: 'https://m.example', state: 'waiting', why: null,
    remoteId: null, url: null, sentAt: null, edited: false, replyTo: null, answers: null,
  }])
})

test('the same form or the same post a second time makes no second copy', async () => {
  const s = await setup()
  s.connect(); s.connect('bluesky')
  const [one, two] = [s.publish(), s.publish()]
  expect(s.begin(one, ['mastodon'], { form: 'f' })).toEqual(['mastodon'])
  expect(s.begin(two, ['mastodon', 'bluesky'], { form: 'f' })).toEqual(['bluesky'])
  expect(s.begin(one, ['mastodon'])).toEqual([])
})

test('two callers cannot both send', async () => {
  const s = await setup()
  s.connect()
  const post = s.publish()
  s.begin(post)
  expect(s.claim(post)).toMatchObject({ postId: post, state: 'sending' })
  expect([s.claim(post), s.claim(post, true)]).toEqual([undefined, undefined])
  s.net.settle(post, 'mastodon', { unclear: 'no answer' }, T)
  expect(s.claim(post)).toBeUndefined() // only the member decides this
  expect(s.claim(post, true)).toMatchObject({ state: 'sending', why: null })
  expect(s.claim(post, true)).toBeUndefined()
})

test('nothing is sent for a deleted post, another account, or after a disconnect', async () => {
  const s = await setup()
  s.connect()
  const [gone, post] = [s.publish(), s.publish()]
  s.begin(gone); s.begin(post)
  s.remove(gone)
  expect(s.claim(gone)).toBeUndefined()
  const link = s.session()!.link
  expect(s.net.claim(post, { ...link, memberId: 'bob' })).toBeUndefined()
  s.net.drop(s.ann.id, 'mastodon')
  expect(s.net.copiesOf(post)).toMatchObject([{ state: 'refused', why: 'disconnected' }])
  expect(s.net.claim(post, link, true)).toBeUndefined()
  s.connect('mastodon', s.unlock, { accountId: 'acc-2' })
  expect(s.claim(post, true)).toBeUndefined()
  s.net.drop(s.ann.id, 'mastodon')
  s.connect()
  expect(s.claim(post, true)).toMatchObject({ state: 'sending' })
})

test('how a request ended is written once', async () => {
  const s = await setup()
  s.connect()
  const post = s.publish()
  s.begin(post)
  expect(s.net.settle(post, 'mastodon', SENT, T)).toBe(false) // not claimed
  s.claim(post)
  expect(s.net.settle(post, 'mastodon', { later: 'busy' }, T)).toBe(true)
  expect(s.net.copiesOf(post)).toMatchObject([{ state: 'waiting', why: 'busy' }])
  s.claim(post)
  s.net.settle(post, 'mastodon', SENT, T)
  expect(s.net.copiesOf(post)).toMatchObject([{ state: 'sent', why: null, remoteId: '7', url: SENT.ok.url, sentAt: T }])
  expect(s.net.settle(post, 'mastodon', { refused: 'no' }, T)).toBe(false)
  expect(s.claim(post, true)).toBeUndefined()
})

test('giving up ends only what waits', async () => {
  const s = await setup()
  s.connect()
  const post = s.publish()
  s.begin(post)
  s.net.giveUp(post, 'mastodon', 'no answer')
  expect(s.net.copiesOf(post)).toMatchObject([{ state: 'refused', why: 'no answer' }])
  s.claim(post, true)
  s.net.giveUp(post, 'mastodon', 'no')
  expect(s.state(post)).toEqual([['mastodon', 'sending']])
})

test('everybody sees only copies that were sent, by visible members, with a web address', async () => {
  const s = await setup()
  s.connect()
  const [sent, refused, unclear] = [s.ended(SENT), s.ended({ refused: 'no' }), s.ended({ unclear: 'no answer' })]
  const odd = s.ended({ ok: { remoteId: '8', url: 'javascript:alert(1)' } })
  const all = [sent, refused, unclear, odd]
  expect([...s.net.of(all)]).toEqual([[sent, [{ network: 'mastodon', url: SENT.ok.url }]]])
  expect(s.net.copiesOf(odd)).toMatchObject([{ state: 'sent', remoteId: '8', url: null }])
  s.raw.prepare(`UPDATE users SET approved_at = NULL WHERE id = ?`).run(s.ann.id)
  expect(s.net.of(all).size).toBe(0)
})

test('an edit is claimed once', async () => {
  const s = await setup()
  s.connect()
  const [sent, refused] = [s.ended(SENT), s.ended({ refused: 'no' })]
  expect([s.net.claimEdit(sent, 'mastodon'), s.net.claimEdit(sent, 'mastodon'), s.net.claimEdit(refused, 'mastodon')]).toEqual([true, false, false])
  expect(s.net.copiesOf(sent)[0].edited).toBe(true)
})

test('the member sees what failed, and what is left of deleted posts', async () => {
  const s = await setup()
  s.connect()
  const [fine, refused, unclear] = [s.ended(SENT), s.ended({ refused: 'no' }), s.ended({ unclear: 'no answer' })]
  const [leftSent, leftUnclear, neverThere] = [s.ended(SENT), s.ended({ unclear: 'no answer' }), s.ended({ refused: 'no' })]
  for (const p of [leftSent, leftUnclear, neverThere]) s.remove(p)
  const seen = () => new Map(s.net.openOnes(s.ann.id).map((c) => [c.postId, c.postGone]))
  expect(seen()).toEqual(new Map([[refused, false], [unclear, false], [leftSent, true], [leftUnclear, true]]))
  expect(s.state(fine)).toEqual([['mastodon', 'sent']])
  const bob = await s.person('bob')
  expect(s.net.openOnes(bob.id)).toEqual([])
  expect(s.net.forget(leftSent, 'mastodon', bob.id)).toBe(false)
  expect(s.net.forget(leftSent, 'mastodon', s.ann.id)).toBe(true)
  expect(seen().has(leftSent)).toBe(false)
})

test('a copy on its way cannot be forgotten: nobody would know of it', async () => {
  const s = await setup()
  s.connect()
  const post = s.publish()
  s.begin(post)
  s.claim(post)
  expect(s.net.forget(post, 'mastodon', s.ann.id)).toBe(false)
  s.net.settle(post, 'mastodon', SENT, T)
  expect(s.net.forget(post, 'mastodon', s.ann.id)).toBe(true)
})

test('after a restart what was being sent is unclear and what waited is given up', async () => {
  const s = await setup()
  s.connect()
  const [sending, waiting, sent] = [s.publish(), s.publish(), s.ended(SENT)]
  s.begin(sending); s.begin(waiting)
  s.claim(sending)
  s.net.restart()
  expect([sending, waiting, sent].map((p) => s.net.copiesOf(p)[0].state)).toEqual(['unclear', 'refused', 'sent'])
  expect(s.net.openOnes(s.ann.id).map((c) => c.why)).not.toContain(null)
})

test('a deleted account takes its connections and copies along, a deleted post does not', async () => {
  const s = await setup()
  s.connect()
  const post = s.ended(SENT)
  s.remove(post)
  expect(s.state(post)).toEqual([['mastodon', 'sent']])
  s.store.deleteLocalAccount({ accountId: s.ann.id, actorId: s.ann.id, now: T })
  for (const table of ['network_links', 'post_copies']) expect(s.raw.prepare(`SELECT count(*) FROM ${table}`).pluck().get()).toBe(0)
})

test('a version-40 database gets the tables; going back to it and forward again keeps them', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'rsc-')), 'x.db')
  const tables = (raw: Awaited<ReturnType<typeof createSqliteRepository>>['raw']) => raw.prepare(`SELECT name FROM sqlite_master WHERE name IN ('network_links', 'post_copies') ORDER BY 1`).pluck().all()
  const first = await createSqliteRepository(file)
  first.raw.prepare(`INSERT INTO users (id, kind, handle, display_name, created_at) VALUES ('ann', 'local', 'ann', 'ann', ?)`).run(T)
  first.raw.exec(`DROP TABLE network_links; DROP TABLE post_copies`)
  first.raw.pragma('user_version = 40')
  first.raw.close()
  const second = await createSqliteRepository(file)
  expect(second.raw.pragma('user_version', { simple: true })).toBe(41)
  expect(tables(second.raw)).toEqual(['network_links', 'post_copies'])
  expect(second.raw.prepare(`SELECT id FROM users`).pluck().all()).toEqual(['ann'])
  second.raw.prepare(`INSERT INTO post_copies (post_id, network, member_id, form, account_id, server, state) VALUES ('p', 'mastodon', 'ann', 'f', 'a', 's', 'sent')`).run()
  second.raw.pragma('user_version = 40')
  second.raw.close()
  const third = await createSqliteRepository(file)
  expect(new NetworkStore(third.raw).copiesOf('p')).toHaveLength(1)
  third.raw.close()
})
