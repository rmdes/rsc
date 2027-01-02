import { test, expect } from 'vitest'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSqliteRepository } from '../src/storage/sqlite.ts'
import { NetworkStore } from '../src/networks/store.ts'
import { browserOf } from '../src/networks/keys.ts'
import type { Network } from '../src/networks/types.ts'
import type { NetworkAnswer } from '../src/networks/answers.ts'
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
    remoteId: null, url: null, sentAt: null, edited: false, replyTo: null, answers: null, pictures: null,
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
  first.raw.exec(`DROP TABLE network_reads; DROP TABLE network_links; DROP TABLE post_copies`)
  first.raw.pragma('user_version = 40')
  first.raw.close()
  const second = await createSqliteRepository(file)
  expect(second.raw.pragma('user_version', { simple: true })).toBe(58)
  expect(tables(second.raw)).toEqual(['network_links', 'post_copies'])
  expect(second.raw.prepare(`SELECT id FROM users`).pluck().all()).toEqual(['ann'])
  second.raw.prepare(`INSERT INTO post_copies (post_id, network, member_id, form, account_id, server, state) VALUES ('p', 'mastodon', 'ann', 'f', 'a', 's', 'sent')`).run()
  second.raw.pragma('user_version = 40')
  second.raw.close()
  const third = await createSqliteRepository(file)
  expect(new NetworkStore(third.raw).copiesOf('p')).toHaveLength(1)
  third.raw.close()
})

// ---- what comes back ----------------------------------------------------------

const MIN = 60_000, DAY = 24 * 60 * MIN
const later = (ms: number) => new Date(Date.parse(T) + ms)
const mia = { person: 'mia@fern.example', name: 'Mia', handle: 'Mia@fern.example', profile: 'https://fern.example/@Mia', picture: 'https://fern.example/mia.png' }
const tom = { person: 'tom@m.example', name: 'Tom', handle: 'tom@m.example', profile: 'https://m.example/@tom', picture: null }
const answer = (id: string, over: Partial<NetworkAnswer> = {}): NetworkAnswer =>
  ({ id, parentId: '7', ...mia, text: `text ${id}`, url: `https://fern.example/@Mia/${id}`, publishedAt: T, ...over })

async function withCopy() {
  const s = await setup()
  s.connect()
  const post = s.ended(SENT)
  const job = s.net.takeDue(later(5 * MIN))!
  const save = (found: Partial<Parameters<NetworkStore['saveRead']>[1]>, at = T) => s.net.saveRead(job, { answers: [], gone: [], ...found }, at)
  const stored = () => s.net.cameBack(post).items.map((a) => [a.kind, a.id, a.state])
  const mode = (m: string) => s.raw.prepare(`INSERT INTO network_modes (member_id, mode) VALUES (?, ?) ON CONFLICT DO UPDATE SET mode = excluded.mode`).run(s.ann.id, m)
  const block = (person: string, member: string | null = s.ann.id) => s.raw.prepare(`INSERT INTO network_blocks (member_id, network, person, name, created_at) VALUES (?, 'mastodon', ?, 'x', ?)`).run(member, person, T)
  const remove = (id: string) => s.raw.prepare(`UPDATE network_answers SET state = 'removed' WHERE remote_id = ?`).run(id)
  return { ...s, post, job, save, stored, mode, block, removeAnswer: remove }
}

test('a copy is asked after a tenth of its age, at least 5 minutes and at most a day, until day 30', async () => {
  const s = await setup()
  s.connect()
  const post = s.ended(SENT)
  s.begin(s.publish())
  expect(s.net.takeDue(later(5 * MIN - 1))).toBeUndefined()
  expect(s.net.takeDue(later(5 * MIN))).toEqual({ postId: post, network: 'mastodon', accountId: 'acc-1', server: 'https://m.example', remoteId: '7', likes: 0, shares: 0 })
  const next = (at: number, wait: number) => {
    expect(s.net.takeDue(later(at + wait - 1))).toBeUndefined()
    expect(s.net.takeDue(later(at + wait))?.postId).toBe(post)
    return at + wait
  }
  expect(next(next(5 * MIN, 5 * MIN), 5 * MIN)).toBe(15 * MIN)
  s.net.takeDue(later(100 * MIN))
  next(100 * MIN, 10 * MIN)
  s.net.takeDue(later(20 * DAY))
  next(20 * DAY, DAY)
  expect(s.net.takeDue(later(30 * DAY))).toBeUndefined()
})

test('not asked: a deleted post, a member nobody sees, a member who turned it off; the longest waiting is first', async () => {
  const s = await withCopy()
  const [second, gone] = [s.ended(SENT), s.ended(SENT)]
  s.remove(gone)
  s.mode('off')
  expect(s.net.takeDue(later(DAY))).toBeUndefined()
  expect(s.save({ answers: [answer('1')] })).toBe(false)
  s.mode('hold')
  s.raw.prepare(`UPDATE users SET approved_at = NULL WHERE id = ?`).run(s.ann.id)
  expect(s.net.takeDue(later(DAY))).toBeUndefined()
  s.repo.people.stampApproved(s.ann.id, T)
  expect([1, 2, 3].map(() => s.net.takeDue(later(DAY))?.postId)).toEqual([second, s.post, undefined])
})

test('answers, likes and shares are stored with their numbers, and shown at once', async () => {
  const s = await withCopy()
  expect(s.save({ answers: [answer('1'), answer('2', { parentId: '1', ...tom })], likes: { count: 9, people: [mia, tom] }, shares: { count: 1, people: [tom] } })).toBe(true)
  const { items, counts } = s.net.cameBack(s.post)
  expect(counts).toEqual([{ network: 'mastodon', likes: 9, shares: 1 }])
  expect(items.map(({ key: _, ...a }) => a)).toEqual([
    { network: 'mastodon', kind: 'answer', ...answer('1'), state: 'shown', changedAt: T }, { network: 'mastodon', kind: 'answer', ...answer('2', { parentId: '1', ...tom }), state: 'shown', changedAt: T },
    { network: 'mastodon', kind: 'like', id: mia.person, parentId: null, ...mia, text: null, url: null, publishedAt: T, state: 'shown', changedAt: T },
    { network: 'mastodon', kind: 'like', id: tom.person, parentId: null, ...tom, text: null, url: null, publishedAt: T, state: 'shown', changedAt: T },
    { network: 'mastodon', kind: 'share', id: tom.person, parentId: null, ...tom, text: null, url: null, publishedAt: T, state: 'shown', changedAt: T },
  ])
  expect(s.net.takeDue(later(DAY))).toMatchObject({ likes: 9, shares: 1 })
  // Another picture, and none any more.
  s.save({ answers: [answer('1', { picture: null }), answer('2', { ...tom, picture: 'https://m.example/tom.png' })] })
  expect(s.net.cameBack(s.post).items.slice(0, 2).map((a) => a.picture)).toEqual([null, 'https://m.example/tom.png'])
})

test('the text follows; an answer goes only when it is said to be gone; a like that is taken back goes', async () => {
  const s = await withCopy()
  s.save({ answers: [answer('1'), answer('2')], likes: { count: 2, people: [mia, tom] } })
  const [{ key }] = s.net.cameBack(s.post).items
  s.save({ answers: [answer('1', { text: 'new' })] }, later(DAY).toISOString())
  expect(s.net.cameBack(s.post).items[0]).toMatchObject({ key, text: 'new', changedAt: T })
  expect(s.net.answerIds(s.job)).toEqual(['1', '2'])
  s.save({ gone: ['2'], likes: { count: 1, people: [tom] } })
  expect(s.stored()).toEqual([['answer', '1', 'shown'], ['like', tom.person, 'shown']])
})

test('what the member removed stays removed when it is read again', async () => {
  const s = await withCopy()
  const found = { answers: [answer('1')], likes: { count: 1, people: [mia] } }
  s.save(found)
  s.removeAnswer('1'); s.removeAnswer(mia.person)
  s.save(found)
  const removed = [['answer', '1', 'removed'], ['like', mia.person, 'removed']]
  expect(s.stored()).toEqual(removed)
  s.save({ likes: { count: 0, people: [] } }) // taken back, and perhaps given again
  expect(s.stored()).toEqual(removed)
  // An account on Bluesky can be switched off and on again. Its words go, the decision stays.
  s.save({ gone: ['1'] })
  expect([s.stored(), s.net.cameBack(s.post).items[0].text, s.net.answerIds(s.job)]).toEqual([removed, null, []])
  s.save(found)
  expect([s.stored(), s.net.cameBack(s.post).items[0].text]).toEqual([removed, 'text 1'])
})

test('hold keeps what is new waiting, and leaves what is shown', async () => {
  const s = await withCopy()
  s.save({ answers: [answer('1')] })
  s.mode('hold')
  s.save({ answers: [answer('1'), answer('2')], likes: { count: 1, people: [mia] } })
  expect(s.stored()).toEqual([['answer', '1', 'shown'], ['answer', '2', 'waiting'], ['like', mia.person, 'waiting']])
})

test('nothing from a blocked person is shown: blocked by the member or by an admin, for this network', async () => {
  const s = await withCopy()
  const bob = (await s.person('bob')).id
  s.block(mia.person)
  s.block(tom.person, bob) // somebody else's block
  const found = { answers: [answer('1'), answer('2', tom)], likes: { count: 2, people: [mia, tom] } }
  s.save(found)
  expect(s.stored()).toEqual([['answer', '1', 'removed'], ['answer', '2', 'shown'], ['like', mia.person, 'removed'], ['like', tom.person, 'shown']])
  s.block(tom.person, null)
  s.save(found)
  expect(new Set(s.stored().map((a) => a[2]))).toEqual(new Set(['removed']))
  s.raw.prepare(`DELETE FROM network_blocks`).run()
  s.save(found) // lifting a block shows nothing by itself
  expect(new Set(s.stored().map((a) => a[2]))).toEqual(new Set(['removed']))
})

test('the time of the state changes with the state, and only then', async () => {
  const s = await withCopy()
  const at = (n: number) => later(n * DAY).toISOString()
  const time = () => s.net.cameBack(s.post).items[0].changedAt
  const found = { answers: [answer('1')] }
  s.save(found)
  const [{ key }] = s.net.cameBack(s.post).items
  const times: string[] = []
  const then = (work: () => unknown) => { work(); times.push(time()) }
  then(() => s.net.act(s.ann.id, key, 'remove', at(1)))
  then(() => s.net.act(s.ann.id, key, 'remove', at(2)))
  then(() => s.net.act(s.ann.id, key, 'show', at(3)))
  then(() => s.net.act(s.ann.id, key, 'show', at(4)))
  then(() => s.net.act(null, key, 'block', at(5)))
  then(() => s.save(found, at(6)))
  s.net.liftBlock(null, s.net.blocked(null)[0].id)
  then(() => s.net.act(null, key, 'show', at(7)))
  s.block(mia.person)
  then(() => s.save(found, at(8)))
  then(() => s.save(found, at(9)))
  s.block(mia.person, null)
  then(() => s.save(found, at(10)))
  expect(times).toEqual([1, 1, 3, 3, 5, 5, 7, 8, 8, 10].map(at))
})

test('answers stand oldest first, but never before what they answer, whatever a server says', async () => {
  const s = await withCopy()
  const say = (id: string, parentId: string, day: number) => answer(id, { parentId, publishedAt: later(day * DAY).toISOString() })
  s.save({ answers: [say('late', '7', 5), say('child', 'late', 1), say('first', '7', 0), say('a', 'b', 6), say('b', 'a', 7), say('self', 'self', 8), say('lost', 'nowhere', 9)] })
  const { answers } = s.net.fromNetworks(s.post)!
  const name = new Map(answers.map((a) => [a.key, a.text.slice(5)]))
  expect(answers.map((a) => [name.get(a.key), a.parentKey && name.get(a.parentKey)])).toEqual([['first', null], ['late', null], ['child', 'late'], ['b', null], ['a', 'b'], ['self', null], ['lost', null]])
})

test('copies of posts here are left out, also of deleted ones, and also when they were stored before', async () => {
  const s = await withCopy()
  const [url, other] = ['https://m.example/@bob/8', 'https://m.example/@bob/9']
  const [kept, deleted] = [url, other].map((u) => s.ended({ ok: { remoteId: u.slice(-1), url: u } }))
  s.save({ answers: [answer('8', { url: `${url}0` })] })
  s.raw.prepare(`UPDATE network_answers SET url = ?`).run(url)
  s.remove(deleted)
  s.save({ answers: [answer('8', { url }), answer('9', { url: other }), answer('10')] })
  expect([s.stored(), s.state(kept)]).toEqual([[['answer', '10', 'shown']], [['mastodon', 'sent']]])
})

test('what is blocked or removed takes nobody\'s place, and there is an end to it too', async () => {
  const s = await withCopy()
  s.save({ answers: Array.from({ length: 200 }, (_, i) => answer(`t${i}`, tom)) })
  s.save({ answers: [answer('1')] })
  expect(s.stored()).toHaveLength(200)
  s.net.act(s.ann.id, s.net.cameBack(s.post).items[0]!.key, 'block', T)
  s.save({ answers: [...Array.from({ length: 1200 }, (_, i) => answer(`t${i}`, tom)), answer('1')] })
  expect(s.stored().filter(([, , state]) => state === 'shown')).toEqual([['answer', '1', 'shown']])
  expect(s.stored()).toHaveLength(1001)
  expect(s.net.answerIds(s.job)[0]).toBe('1') // asked for first when it is missing
})

test('at most 200 answers for a copy, however often it is read', async () => {
  const s = await withCopy()
  const many = (from: number, n: number) => Array.from({ length: n }, (_, i) => answer(`${from + i}`))
  s.save({ answers: many(0, 150) })
  s.save({ answers: [...many(1000, 100), answer('0', { text: 'new' })] })
  expect(s.stored()).toHaveLength(200)
  expect(s.net.cameBack(s.post).items.find((a) => a.id === '0')?.text).toBe('new')
})

test('nothing is stored for a post that was deleted, or a copy that was forgotten, while it was read', async () => {
  const s = await withCopy()
  s.net.forget(s.post, 'mastodon', s.ann.id)
  expect(s.save({ answers: [answer('1')] })).toBe(false)
  const t = await withCopy()
  t.remove(t.post)
  expect(t.save({ answers: [answer('1')] })).toBe(false)
  expect([s, t].map((x) => x.raw.prepare(`SELECT count(*) FROM network_answers`).pluck().get())).toEqual([0, 0])
})

test('answers go with the post, the member\'s rows with the member, and an admin\'s block stays', async () => {
  const s = await withCopy()
  const rows = () => ['network_answers', 'network_replies', 'network_reads', 'network_modes', 'network_blocks'].map((t) => s.raw.prepare(`SELECT count(*) FROM ${t}`).pluck().get())
  s.save({ answers: [answer('1')], likes: { count: 1, people: [mia] } })
  s.mode('hold'); s.block(mia.person); s.block(mia.person, null)
  expect(() => s.block(mia.person, null)).toThrow(/UNIQUE/)
  const reply = s.publish()
  s.raw.prepare(`INSERT INTO network_replies (post_id, answer) SELECT ?, id FROM network_answers WHERE kind = 'answer'`).run(reply)
  expect(rows()).toEqual([2, 1, 1, 1, 2])
  s.remove(s.post)
  expect(rows()).toEqual([0, 0, 1, 1, 2])
  s.store.deleteLocalAccount({ accountId: s.ann.id, actorId: s.ann.id, now: T })
  expect(rows()).toEqual([0, 0, 0, 0, 1])
})

test('a version-41 database gets the tables for answers; going back to it and forward again keeps them', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'rsc-')), 'x.db')
  const names = ['network_answers', 'network_blocks', 'network_modes', 'network_reads', 'network_replies']
  const first = await createSqliteRepository(file)
  first.raw.prepare(`INSERT INTO users (id, kind, handle, display_name, created_at) VALUES ('ann', 'local', 'ann', 'ann', ?)`).run(T)
  first.raw.prepare(`INSERT INTO post_copies (post_id, network, member_id, form, account_id, server, state) VALUES ('p', 'mastodon', 'ann', 'f', 'a', 's', 'sent')`).run()
  first.raw.exec([...names].reverse().map((t) => `DROP TABLE ${t}`).join(';'))
  first.raw.pragma('user_version = 41')
  first.raw.close()
  const second = await createSqliteRepository(file)
  expect(second.raw.pragma('user_version', { simple: true })).toBe(58)
  expect(second.raw.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (SELECT value FROM json_each(?)) ORDER BY 1`).pluck().all(JSON.stringify(names))).toEqual(names)
  second.raw.exec(`INSERT INTO network_modes VALUES ('ann', 'hold'); INSERT INTO network_reads VALUES ('p', 'mastodon', 3, 1, '${T}')`)
  second.raw.pragma('user_version = 41')
  second.raw.close()
  const third = await createSqliteRepository(file)
  expect(third.raw.prepare(`SELECT mode, likes FROM network_modes, network_reads`).all()).toEqual([{ mode: 'hold', likes: 3 }])
  expect(new NetworkStore(third.raw).copiesOf('p')).toHaveLength(1)
  third.raw.close()
})
