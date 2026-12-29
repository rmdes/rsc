import { test, expect } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSqliteRepository } from '../src/storage/sqlite.ts'
import { sweepHousekeeping } from '../src/housekeeping.ts'
import { loadConfig } from '../src/config.ts'
import { WebmentionStore, type ReadResponse } from '../src/webmentions/store.ts'
import { authorKey } from '../src/webmentions/rules.ts'
import { makeTestApp, PUB } from './approval-helper.ts'

const T = '2026-12-29T00:00:00.000Z'
const later = (ms: number) => new Date(Date.parse(T) + ms).toISOString()
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR
const PAGE = 'https://a.example/re'

async function setup() {
  const t = await makeTestApp()
  const raw = t.repo.raw
  const wm = new WebmentionStore(raw)
  const person = async (name: string) => {
    const { user } = await t.me(await t.register(`${name}@x.test`))
    t.repo.people.stampApproved(user.id, T)
    return user
  }
  const ann = await person('ann')
  const publish = (author = ann) => t.store.createLocalPost({ author: { ...author, kind: 'local', feedUrl: null, createdAt: T, authUserId: null }, content: 'hi', replyToId: null, now: T, publicUrl: PUB }).id
  const post = publish()
  const read = (over: Partial<ReadResponse> = {}): ReadResponse => ({ kind: 'reply', page: PAGE, site: 'a.example', authorName: 'Al', authorUrl: 'https://a.example/al', content: '<p>one</p>', publishedAt: T, ...over })
  // Page n of a host, sent as itself.
  const from = (host: string, n: number, over: { postId?: string; now?: string } = {}) => {
    const page = `https://${host}/${n}`
    wm.apply({ postId: over.postId ?? post, source: page, read: read({ page, site: host, authorUrl: '' }), now: over.now ?? T })
  }
  const apply = (over: Partial<ReadResponse> = {}, now = T, source = over.page ?? PAGE) => wm.apply({ postId: post, source, read: read(over), now })
  const rule = (owner: string | null, action: 'allow' | 'block', covers: 'person' | 'site', site: string, authorUrl = '') =>
    raw.prepare(`INSERT INTO webmention_rules (owner_id, action, covers, site, author_url, created_at) VALUES (?, ?, ?, ?, ?, ?)`).run(owner, action, covers, site, authorUrl, T)
  const rows = () => raw.prepare(`SELECT post_id AS postId, source, page, site, kind, author_name AS authorName, content, changed_at AS changedAt, state, decided_by_admin AS byAdmin FROM webmentions ORDER BY rowid`).all() as
    { postId: string; source: string; page: string; site: string; kind: string; authorName: string; content: string; changedAt: string; state: string; byAdmin: number }[]
  const setting = (key: string, value: string) => t.repo.setSetting(key, value)
  return { ...t, raw, wm, ann, person, publish, post, read, apply, from, rule, rows, setting }
}

test('the site switch, the setting for members and a member\'s own choice give the mode', async () => {
  const s = await setup()
  expect([s.wm.siteOn(), s.wm.modeFor(s.ann.id)]).toEqual([true, 'accept'])
  await s.setting('webmentions_default', 'hold')
  expect(s.wm.modeFor(s.ann.id)).toBe('hold')
  s.raw.prepare(`INSERT INTO webmention_modes (user_id, mode) VALUES (?, 'accept')`).run(s.ann.id)
  expect(s.wm.modeFor(s.ann.id)).toBe('accept')
  await s.setting('webmentions', 'off')
  expect([s.wm.siteOn(), s.wm.modeFor(s.ann.id)]).toEqual([false, 'off'])
})

test('only a federating post of a visible member accepts webmentions', async () => {
  const s = await setup()
  expect(s.wm.acceptingPost(s.post)).toEqual({ ownerId: s.ann.id, mode: 'accept' })
  expect(s.wm.acceptingPost('nothing')).toBeUndefined()
  const guestOnly = s.publish()
  s.raw.prepare(`UPDATE posts SET local_only = 1 WHERE id = ?`).run(guestOnly)
  expect(s.wm.acceptingPost(guestOnly)).toBeUndefined()
  s.raw.prepare(`UPDATE users SET approved_at = NULL WHERE id = ?`).run(s.ann.id)
  expect(s.wm.acceptingPost(s.post)).toBeUndefined()
})

test('the rules for a member are their own and the admin\'s', async () => {
  const s = await setup()
  const bob = await s.person('bob')
  s.rule(s.ann.id, 'allow', 'site', 'a.example')
  s.rule(null, 'block', 'person', '', 'b.example/x')
  s.rule(bob.id, 'block', 'site', 'c.example')
  expect(s.wm.rulesFor(s.ann.id)).toEqual([
    { byAdmin: false, action: 'allow', covers: 'site', site: 'a.example', authorUrl: '' },
    { byAdmin: true, action: 'block', covers: 'person', site: '', authorUrl: 'b.example/x' },
  ])
  // One rule per subject and owner, the admin's too.
  expect(() => s.rule(null, 'allow', 'person', '', 'b.example/x')).toThrow(/UNIQUE/)
})

test('a new response waits, is shown, or is not stored, as decided', async () => {
  const s = await setup()
  s.apply()
  expect(s.rows()).toEqual([{ postId: s.post, source: PAGE, page: PAGE, site: 'a.example', kind: 'reply', authorName: 'Al', content: '<p>one</p>', changedAt: T, state: 'waiting', byAdmin: 0 }])
  s.rule(s.ann.id, 'allow', 'person', 'a.example', authorKey('http://www.a.example/al/'))
  s.apply({ page: `${PAGE}/2` })
  expect(s.rows()[1].state).toBe('shown') // the author under another spelling
  s.rule(null, 'block', 'site', 'a.example')
  s.apply({ page: `${PAGE}/3` })
  expect(s.rows()).toHaveLength(2)
  expect(s.wm.hasResponse(s.post, PAGE)).toBe(true)
  expect(s.wm.hasResponse(s.post, `${PAGE}/3`)).toBe(false)
})

test('one page is one response, whatever address it was sent by; the first one stays', async () => {
  const s = await setup()
  s.apply({}, T, 'https://short.example/1')
  s.apply({ content: '<p>two</p>' }, later(MIN), 'https://short.example/2')
  expect(s.rows()).toMatchObject([{ source: 'https://short.example/1', page: PAGE, content: '<p>two</p>' }])
  expect(s.wm.hasResponse(s.post, 'https://short.example/1')).toBe(true)
  expect(s.wm.hasResponse(s.post, PAGE)).toBe(true)
  expect(s.wm.hasResponse(s.post, 'https://short.example/2')).toBe(false)
  s.apply({}, T, 'https://short.example/1')
  s.wm.apply({ postId: s.publish(), source: PAGE, read: s.read(), now: T })
  expect(s.rows()).toHaveLength(2) // the same page may answer another post
})

test.each([
  ['http to https', 'http://a.example/re', 'a.example', PAGE, 'a.example'],
  ['to www.', PAGE, 'a.example', 'https://www.a.example/re', 'www.a.example'],
  ['from www.', 'https://www.a.example/re', 'www.a.example', PAGE, 'a.example'],
])('a page that moved %s takes its response along, with its state and decision', async (_n, from, fromSite, to, toSite) => {
  const s = await setup()
  s.apply({ page: from, site: fromSite })
  s.raw.prepare(`UPDATE webmentions SET state = 'shown', decided_by_admin = 1`).run()
  const id = () => s.raw.prepare(`SELECT id FROM webmentions`).pluck().all()
  const before = id()
  s.apply({ page: to, site: toSite }, later(MIN), from)
  expect(s.rows()).toMatchObject([{ source: from, page: to, site: toSite, state: 'shown', byAdmin: 1, changedAt: T }])
  expect(id()).toEqual(before)
})

test('a move to another site does not take an allowed sender\'s state along', async () => {
  const s = await setup()
  s.rule(s.ann.id, 'allow', 'site', 'a.example')
  s.apply()
  s.apply({ page: 'https://b.example/re', site: 'b.example' }, later(MIN), PAGE)
  expect(s.rows()).toMatchObject([{ source: PAGE, page: 'https://b.example/re', site: 'b.example', state: 'waiting' }])
})

test('a page that now shows another author is decided on its own', async () => {
  const s = await setup()
  const old = 'http://a.example/re'
  s.apply({ page: old })
  s.raw.prepare(`UPDATE webmentions SET state = 'hidden'`).run()
  s.apply({ authorUrl: 'https://a.example/bo' }, later(MIN), old)
  expect(s.rows()).toMatchObject([{ page: old, state: 'hidden', content: '' }, { page: PAGE, state: 'waiting' }])
})

test.each(['before', 'after'])('a stranger with a hidden response who redirects to Jane\'s reply, %s hers is recorded, changes nothing for her', async (when) => {
  const s = await setup()
  const theirs = 'https://stranger.example/r'
  const jane = () => s.rows().find((r) => r.page === PAGE)
  s.apply({ page: theirs, site: 'stranger.example', authorUrl: 'https://stranger.example/s', content: '<p>spam</p>' })
  s.raw.prepare(`UPDATE webmentions SET state = 'hidden', decided_by_admin = 1`).run()
  if (when === 'after') s.apply()
  s.apply({}, later(MIN), theirs)
  if (when === 'before') s.apply({}, later(2 * MIN))
  expect(jane()).toMatchObject({ state: 'waiting', byAdmin: 0, content: '<p>one</p>' })
  expect(s.rows()).toHaveLength(2)
  expect(s.rows()[0]).toMatchObject({ page: theirs, state: 'hidden', byAdmin: 1, content: '' })
})

test('a hidden response stays hidden after its page moved', async () => {
  const s = await setup()
  const old = 'http://a.example/re'
  s.rule(s.ann.id, 'allow', 'site', 'a.example')
  s.apply({ page: old })
  s.raw.prepare(`UPDATE webmentions SET state = 'hidden'`).run()
  s.apply({ content: '<p>two</p>' }, later(MIN), old)
  expect(s.rows()).toMatchObject([{ page: old, state: 'hidden', content: '' }, { page: PAGE, state: 'hidden', content: '<p>two</p>' }])
})

test.each([['a member', 0], ['an admin', 1]])('a response hidden by %s cannot be revived by redirecting its page away and back', async (_n, byAdmin) => {
  const s = await setup()
  const B = 'https://a.example/b', C = 'https://a.example/c'
  s.rule(s.ann.id, 'allow', 'site', 'a.example')
  s.apply({ page: B })
  s.raw.prepare(`UPDATE webmentions SET state = 'hidden', decided_by_admin = ?`).run(byAdmin)
  s.apply({ page: C }, later(MIN), B)
  expect(s.rows()).toMatchObject([{ page: B, state: 'hidden', content: '', byAdmin }, { source: B, page: C, state: 'hidden', content: '<p>one</p>', byAdmin }])
  s.apply({ page: B }, later(2 * MIN)) // restored, and sent again
  expect(s.rows()).toMatchObject([{ page: B, state: 'hidden', content: '<p>one</p>', byAdmin }, { page: C, state: 'hidden' }])
  // removed() still comes to an end.
  expect(s.wm.removed({ postId: s.post, source: B })).toBe(C)
  expect(s.wm.removed({ postId: s.post, source: C })).toBeNull()
  expect(s.wm.removed({ postId: s.post, source: B })).toBeNull()
})

test.each([['a member', 0], ['an admin', 1]])('a response hidden by %s stays on record when its page leads to one already there', async (_n, byAdmin) => {
  const s = await setup()
  const B = 'https://a.example/b', C = 'https://a.example/c'
  s.rule(s.ann.id, 'allow', 'site', 'a.example')
  s.apply({ page: C })
  s.apply({ page: B })
  s.raw.prepare(`UPDATE webmentions SET state = 'hidden', decided_by_admin = ? WHERE page = ?`).run(byAdmin, B)
  s.apply({ page: C }, later(MIN), B)
  expect(s.rows()).toMatchObject([{ page: C, state: 'shown', byAdmin: 0 }, { page: B, state: 'hidden', content: '', byAdmin }])
  s.apply({ page: B }, later(2 * MIN))
  expect(s.rows()).toMatchObject([{ page: C, state: 'shown' }, { page: B, state: 'hidden', byAdmin }])
})

test('a hidden response\'s new page is put on record also while webmentions are off', async () => {
  const s = await setup()
  const B = 'https://a.example/b'
  s.apply({ page: B })
  s.raw.prepare(`UPDATE webmentions SET state = 'hidden'`).run()
  await s.setting('webmentions', 'off')
  s.apply({}, later(MIN), B)
  expect(s.rows()).toMatchObject([{ page: B, state: 'hidden' }, { page: PAGE, state: 'hidden' }])
})

test('when the new page already has a response, the old one goes', async () => {
  const s = await setup()
  const old = 'http://a.example/re'
  s.apply({ page: old })
  s.apply()
  s.apply({}, later(MIN), old)
  expect(s.rows()).toMatchObject([{ source: PAGE, page: PAGE }])
})

test('a stranger\'s redirect to a reply changes nothing of it', async () => {
  const s = await setup()
  s.apply()
  const was = s.rows()
  s.apply({}, later(MIN), 'https://stranger.example/r')
  expect(s.rows()).toEqual(was)
})

test('changed text is decided again and ends an admin decision; unchanged text changes nothing', async () => {
  const s = await setup()
  s.rule(s.ann.id, 'allow', 'site', 'a.example')
  s.apply()
  s.raw.prepare(`UPDATE webmentions SET decided_by_admin = 1`).run()
  s.apply({ publishedAt: later(DAY) }, later(MIN))
  expect(s.rows()[0]).toMatchObject({ state: 'shown', byAdmin: 1, changedAt: T })
  s.apply({ content: '<p>two</p>' }, later(MIN))
  expect(s.rows()[0]).toMatchObject({ state: 'shown', byAdmin: 0, changedAt: later(MIN), content: '<p>two</p>' })

  s.raw.prepare(`DELETE FROM webmention_rules`).run()
  s.raw.prepare(`UPDATE webmentions SET decided_by_admin = 1`).run()
  s.apply({ content: '<p>two</p>' }, later(2 * MIN))
  expect(s.rows()[0]).toMatchObject({ state: 'shown', byAdmin: 1, changedAt: later(MIN) })
  s.apply({ content: '<p>two</p>', authorName: 'Mallory' }, later(3 * MIN))
  expect(s.rows()[0]).toMatchObject({ state: 'waiting', byAdmin: 0, authorName: 'Mallory' })
})

test('hidden stays hidden with changed text, and an admin\'s hiding stays theirs', async () => {
  const s = await setup()
  s.rule(s.ann.id, 'allow', 'site', 'a.example')
  s.apply()
  s.raw.prepare(`UPDATE webmentions SET state = 'hidden', decided_by_admin = 1`).run()
  s.apply({ content: '<p>two</p>' }, later(MIN))
  expect(s.rows()[0]).toMatchObject({ state: 'hidden', byAdmin: 1, content: '<p>two</p>' })
})

test('an update from a sender who is now blocked is hidden', async () => {
  const s = await setup()
  s.apply()
  s.rule(s.ann.id, 'block', 'site', 'a.example')
  s.apply({}, later(MIN))
  expect(s.rows()[0]).toMatchObject({ state: 'hidden', changedAt: later(MIN) })
})

test('an admin\'s showing does not make a member\'s block the admin\'s', async () => {
  const s = await setup()
  s.apply()
  s.raw.prepare(`UPDATE webmentions SET state = 'shown', decided_by_admin = 1`).run()
  s.rule(s.ann.id, 'block', 'person', '', authorKey('https://b.example/mal'))
  s.apply({ authorUrl: 'https://b.example/mal' }, later(MIN))
  expect(s.rows()[0]).toMatchObject({ state: 'hidden', byAdmin: 0 })
})

test('while off, nothing new is stored and changed text waits', async () => {
  const s = await setup()
  s.rule(s.ann.id, 'allow', 'site', 'a.example')
  s.apply()
  await s.setting('webmentions', 'off')
  s.apply({ page: `${PAGE}/2` })
  s.apply({}, later(MIN))
  expect(s.rows()).toMatchObject([{ state: 'shown', changedAt: T }])
  s.apply({ content: '<p>two</p>' }, later(MIN))
  expect(s.rows()).toMatchObject([{ state: 'waiting', content: '<p>two</p>' }])
})

test('nothing is stored for a post that is gone', async () => {
  const s = await setup()
  s.wm.apply({ postId: 'nothing', source: PAGE, read: s.read(), now: T })
  expect(s.rows()).toEqual([])
})

test('a page that is gone takes its response; a hidden one stays as an empty record', async () => {
  const s = await setup()
  s.rule(s.ann.id, 'allow', 'site', 'a.example')
  for (const state of ['shown', 'waiting']) {
    s.apply()
    s.raw.prepare(`UPDATE webmentions SET state = ?`).run(state)
    expect(s.wm.removed({ postId: s.post, source: PAGE })).toBeNull()
    expect(s.rows()).toEqual([])
  }
  s.apply()
  s.raw.prepare(`UPDATE webmentions SET state = 'hidden'`).run()
  expect(s.wm.removed({ postId: s.post, source: PAGE })).toBeNull()
  expect(s.rows()).toMatchObject([{ state: 'hidden', content: '' }])
  expect(s.rows()[0].changedAt).not.toBe(T)
  s.apply({}, later(MIN)) // back again
  expect(s.rows()).toMatchObject([{ state: 'hidden', content: '<p>one</p>' }])
})

test('only the page itself removes a response; an address that led to it sends us to the page', async () => {
  const s = await setup()
  const via = 'https://short.example/1'
  s.apply({}, T, via) // the other address came first
  expect(s.wm.removed({ postId: s.post, source: via })).toBe(PAGE)
  expect(s.rows()).toMatchObject([{ source: via, content: '<p>one</p>', changedAt: T }])
  expect(s.wm.removed({ postId: s.publish(), source: via })).toBeNull()
  expect(s.wm.removed({ postId: s.post, source: PAGE })).toBeNull()
  expect(s.rows()).toEqual([])

  s.apply() // the page came first: a stranger's redirect to it later is not recorded
  s.apply({}, later(MIN), 'https://stranger.example/r')
  expect(s.wm.removed({ postId: s.post, source: 'https://stranger.example/r' })).toBeNull()
  expect(s.rows()).toHaveLength(1)
})

test('an address that was a page and now redirects: its old response goes, the new page is read', async () => {
  const s = await setup()
  s.apply()
  s.apply({ page: `${PAGE}/new` }, T, PAGE)
  expect(s.wm.removed({ postId: s.post, source: PAGE })).toBe(`${PAGE}/new`)
  expect(s.rows()).toMatchObject([{ page: `${PAGE}/new` }])
})

test('two emptied rows whose addresses lead to each other end the chain', async () => {
  const s = await setup()
  const P = `${PAGE}/p`, Q = `${PAGE}/q`
  s.apply({ page: Q }, T, P)
  s.apply({ page: P }, T, `${PAGE}/x`)
  // apply() would move the first row instead, so the pair is made by hand.
  s.raw.prepare(`UPDATE webmentions SET source = ? WHERE page = ?`).run(Q, P)
  s.raw.prepare(`UPDATE webmentions SET state = 'hidden'`).run()
  expect(s.wm.removed({ postId: s.post, source: P })).toBe(Q)
  expect(s.wm.removed({ postId: s.post, source: Q })).toBeNull()
  expect(s.wm.removed({ postId: s.post, source: P })).toBeNull()
})

test('news that arrives in the millisecond a retry was claimed is kept', async () => {
  const s = await setup()
  const queue = (now: string) => s.wm.queueRead({ postId: s.post, source: PAGE, now })
  queue(T)
  s.wm.retryJob(s.wm.dueJobs(T, 1, new Set())[0], 'x', T)
  const due = later(15 * MIN)
  const [job] = s.wm.dueJobs(due, 1, new Set())
  queue(due)
  s.wm.finishJob(job)
  expect(s.wm.dueJobs(later(HOUR), 1, new Set())).toMatchObject([{ id: job.id, attempts: 0 }])
})

test('a queued pair is one job, and survives news that arrives while it runs', async () => {
  const s = await setup()
  const queue = (now: string) => s.wm.queueRead({ postId: s.post, source: PAGE, now })
  expect(queue(T)).toBe('queued')
  const [job] = s.wm.dueJobs(T, 10, new Set())
  expect(job).toEqual({ id: job.id, kind: 'read', postId: s.post, url: PAGE, attempts: 0, claim: T })
  queue(T) // in the same millisecond
  s.wm.finishJob(job)
  expect(s.wm.retryJob(job, 'x', T)).toBe(true)
  s.wm.postpone(job, later(DAY))
  const [again] = s.wm.dueJobs(later(1), 10, new Set())
  expect(again).toMatchObject({ id: job.id, attempts: 0 })
  queue(later(1))
  s.wm.finishJob(again)
  s.wm.finishJob(s.wm.dueJobs(later(2), 10, new Set())[0])
  expect(s.wm.dueJobs(later(DAY), 10, new Set())).toEqual([])
})

test('due jobs: the oldest first, up to the limit, without the running and the later ones', async () => {
  const s = await setup()
  for (const [n, at] of [[1, 2], [2, 1], [3, 3], [4, HOUR]]) s.wm.queueRead({ postId: s.post, source: `${PAGE}/${n}`, now: later(at) })
  const due = s.wm.dueJobs(later(3), 2, new Set())
  expect(due.map((j) => j.url)).toEqual([`${PAGE}/2`, `${PAGE}/1`])
  expect(s.wm.dueJobs(later(3), 10, new Set(due.map((j) => j.id))).map((j) => j.url)).toEqual([`${PAGE}/3`])
  s.wm.postpone(due[0], later(DAY))
  expect(s.wm.dueJobs(later(DAY), 10, new Set()).at(-1)).toMatchObject({ url: `${PAGE}/2`, attempts: 0, claim: later(DAY) })
})

test.each(['read', 'expand', 'send'])('a %s job is tried again after 15 minutes and 1, 4, 12 and 24 hours, then given up', async (kind) => {
  const s = await setup()
  s.raw.prepare(`INSERT INTO webmention_jobs (kind, post_id, url, next_attempt_at) VALUES (?, ?, 'u', ?)`).run(kind, s.post, T)
  let now = T
  for (const wait of [15 * MIN, HOUR, 4 * HOUR, 12 * HOUR, 24 * HOUR]) {
    const [job] = s.wm.dueJobs(now, 1, new Set())
    expect(s.wm.retryJob(job, 'no answer', now)).toBe(true)
    const next = new Date(Date.parse(now) + wait).toISOString()
    expect(s.wm.dueJobs(new Date(Date.parse(next) - 1).toISOString(), 1, new Set())).toEqual([])
    now = next
  }
  const [job] = s.wm.dueJobs(now, 1, new Set())
  expect(job.attempts).toBe(5)
  expect(s.wm.retryJob(job, 'no answer', now)).toBe(false)
  expect(s.raw.prepare(`SELECT state, error FROM webmention_jobs`).all()).toEqual(kind === 'send' ? [{ state: 'failed', error: 'no answer' }] : [])
})

test.each([['read', []], ['expand', []], ['send', [{ state: 'done' }]]] as const)('a finished %s job', async (kind, left) => {
  const s = await setup()
  s.raw.prepare(`INSERT INTO webmention_jobs (kind, post_id, url, next_attempt_at) VALUES (?, ?, 'u', ?)`).run(kind, s.post, T)
  s.wm.finishJob(s.wm.dueJobs(T, 1, new Set())[0])
  expect(s.raw.prepare(`SELECT state FROM webmention_jobs`).all()).toEqual(left)
})

test('50 pages of one site wait to be read, unless a retry can make room', async () => {
  const s = await setup()
  const queue = (source: string) => s.wm.queueRead({ postId: s.post, source, now: T })
  for (let i = 0; i < 50; i++) expect(queue(`https://s${i}.a.example/p`)).toBe('queued')
  expect(queue('https://a.example./p')).toBe('full')
  expect(queue('https://s0.a.example/p')).toBe('queued') // already there
  expect(queue('https://b.example/p')).toBe('queued')
  s.raw.prepare(`UPDATE webmention_jobs SET attempts = 1 WHERE url IN ('https://s3.a.example/p', 'https://s7.a.example/p', 'https://b.example/p')`).run()
  expect(queue('https://a.example/p')).toBe('queued')
  const has = (url: string) => s.raw.prepare(`SELECT 1 FROM webmention_jobs WHERE url = ?`).get(url) !== undefined
  expect([has('https://s3.a.example/p'), has('https://s7.a.example/p'), has('https://b.example/p')]).toEqual([false, true, true])
})

test('1,000 pages wait to be read, unless a retry can make room', async () => {
  const s = await setup()
  const put = s.raw.prepare(`INSERT INTO webmention_jobs (kind, post_id, url, next_attempt_at) VALUES ('read', ?, ?, ?)`)
  for (let i = 0; i < 1000; i++) put.run(s.post, `https://h${i}.example/p`, T)
  put.run(s.post + 'x', 'https://other.example/p', T)
  s.raw.prepare(`UPDATE webmention_jobs SET kind = 'send' WHERE url = 'https://other.example/p'`).run() // sending does not count
  const queue = () => s.wm.queueRead({ postId: s.post, source: 'https://new.example/p', now: T })
  expect(queue()).toBe('full')
  s.raw.prepare(`UPDATE webmention_jobs SET attempts = 2 WHERE url IN ('https://h5.example/p', 'https://h9.example/p')`).run()
  expect(queue()).toBe('queued')
  expect(s.raw.prepare(`SELECT url FROM webmention_jobs WHERE url IN ('https://h5.example/p', 'https://h9.example/p')`).pluck().all()).toEqual(['https://h9.example/p'])
})

test('10 responses of one site wait for a member, over all their posts', async () => {
  const s = await setup()
  const bob = await s.person('bob')
  const second = s.publish()
  for (let i = 0; i < 10; i++) s.from(`s${i}.a.example`, i, { postId: i % 2 ? second : s.post })
  s.from('a.example', 10)
  expect(s.rows()).toHaveLength(10)
  s.from('b.example', 1)
  s.from('a.example', 11, { postId: s.publish(bob) })
  s.rule(s.ann.id, 'allow', 'site', 'a.example')
  s.from('a.example', 12) // shown: does not wait
  expect(s.rows()).toHaveLength(13)
})

test('200 responses wait for a member; the oldest of the site with the most makes room', async () => {
  const s = await setup()
  s.from('old.example', 0, { now: later(-DAY) })
  for (let i = 0; i < 3; i++) s.from(`h${i}.big.example`, i, { now: later(i) })
  // two each of 98 other sites: 200 with the four above
  for (let i = 0; i < 98; i++) for (const n of [1, 2]) s.from(`site${i}.example`, n, { now: later(HOUR) })
  expect(s.rows()).toHaveLength(200)
  s.from('new.example', 1, { now: later(2 * HOUR) })
  const pages = s.rows().map((r) => r.page)
  expect(pages).toHaveLength(200)
  expect(pages).not.toContain('https://h0.big.example/0')
  expect(pages).toEqual(expect.arrayContaining(['https://old.example/0', 'https://h1.big.example/1', 'https://new.example/1']))
})

test('a list that grew past 200 is brought back to it, from whoever has the most each time', async () => {
  const s = await setup()
  for (let i = 0; i < 5; i++) s.from(`h${i}.big.example`, i, { now: later(i) })
  s.raw.prepare(`UPDATE webmentions SET state = 'shown'`).run()
  for (let i = 0; i < 100; i++) for (const n of [1, 2]) s.from(`site${i}.example`, n, { now: later(HOUR) })
  s.raw.prepare(`UPDATE webmentions SET state = 'waiting'`).run() // the five came back
  s.from('new.example', 1, { now: later(2 * HOUR) })
  const pages = s.rows().map((r) => r.page)
  expect(pages).toHaveLength(200)
  // Six go: three of the five bring that site level, then the oldest of all, one a site.
  expect(pages.filter((p) => p.includes('.big.example'))).toEqual(['https://h4.big.example/4'])
  expect(pages).not.toContain('https://site0.example/1')
  expect(pages).not.toContain('https://site1.example/1')
  expect(pages).toContain('https://site2.example/1')
  expect(pages).toContain('https://new.example/1')
})

test('the sweep removes responses that waited more than 30 days and nothing else', async () => {
  const s = await setup()
  const put = (n: number, state: string, at: string) => {
    s.from(`h${n}.example`, n, { now: at })
    s.raw.prepare(`UPDATE webmentions SET state = ? WHERE page = ?`).run(state, `https://h${n}.example/${n}`)
  }
  put(1, 'waiting', later(-30 * DAY - 1))
  put(2, 'waiting', later(-30 * DAY))
  put(3, 'shown', later(-99 * DAY))
  put(4, 'hidden', later(-99 * DAY))
  expect(s.wm.sweep(T)).toBe(1)
  expect(s.rows().map((r) => r.site)).toEqual(['h2.example', 'h3.example', 'h4.example'])
})

test('the sweep removes the jobs of a deleted post once none of them is pending', async () => {
  const s = await setup()
  const put = s.raw.prepare(`INSERT INTO webmention_jobs (kind, post_id, url, state, next_attempt_at) VALUES ('send', ?, ?, ?, ?)`)
  put.run(s.post, 'a', 'done', T)
  put.run('gone', 'a', 'done', T)
  put.run('gone', 'b', 'failed', T)
  put.run('telling', 'a', 'done', T)
  put.run('telling', 'b', 'pending', T)
  s.wm.sweep(T)
  expect(s.raw.prepare(`SELECT post_id || url FROM webmention_jobs ORDER BY id`).pluck().all()).toEqual([`${s.post}a`, 'tellinga', 'tellingb'])
})

test('the hourly housekeeping sweeps', async () => {
  const s = await setup()
  s.from('a.example', 1, { now: '2020-01-01T00:00:00.000Z' })
  await sweepHousekeeping(s.repo, loadConfig({ RSC_TOKEN: 'x', RSC_AUTH_SECRET: 'x' }), s.store, s.wm)
  expect(s.rows()).toEqual([])
})

test('responses go with their post and their account, which also takes its rules and mode', async () => {
  const s = await setup()
  const second = s.publish()
  s.apply()
  s.from('b.example', 1, { postId: second })
  s.rule(s.ann.id, 'allow', 'site', 'a.example')
  s.rule(null, 'block', 'site', 'c.example')
  s.raw.prepare(`INSERT INTO webmention_modes (user_id, mode) VALUES (?, 'hold')`).run(s.ann.id)
  s.store.deleteLocalPost({ postId: second, actor: { kind: 'author' }, now: T })
  expect(s.rows().map((r) => r.postId)).toEqual([s.post])
  s.store.deleteLocalAccount({ accountId: s.ann.id, actorId: s.ann.id, now: T })
  expect(s.rows()).toEqual([])
  expect(s.raw.prepare(`SELECT site FROM webmention_rules`).pluck().all()).toEqual(['c.example'])
  expect(s.raw.prepare(`SELECT count(*) FROM webmention_modes`).pluck().get()).toBe(0)
})

test('a held answer goes with its waiting post', async () => {
  const s = await setup()
  s.repo.people.hold({ authorId: s.ann.id, content: 'x', replyToId: s.post, now: T })
  const [held] = s.repo.people.listHeld(s.ann.id)
  s.raw.prepare(`INSERT INTO held_answers (held_post_id, webmention_id) VALUES (?, 'w')`).run(held.id)
  s.repo.people.deleteHeld(s.ann.id, held.id)
  expect(s.raw.prepare(`SELECT count(*) FROM held_answers`).pluck().get()).toBe(0)
})

// RUNNING.md, "Going back": the previous image opens the database at the older version.
test('back to version 29 and forward again keeps what was stored', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'rsc-')), 'x.db')
  const first = await createSqliteRepository(file)
  first.raw.prepare(`INSERT INTO users (id, kind, handle, display_name, created_at) VALUES ('ann', 'local', 'ann', 'ann', ?)`).run(T)
  first.raw.prepare(`INSERT INTO webmention_modes (user_id, mode) VALUES ('ann', 'hold')`).run()
  first.raw.prepare(`INSERT INTO webmention_rules (owner_id, action, covers, site, author_url, created_at) VALUES (NULL, 'block', 'site', 'a.example', '', ?)`).run(T)
  first.raw.pragma('user_version = 29')
  first.raw.close()
  const again = await createSqliteRepository(file)
  expect(again.raw.pragma('user_version', { simple: true })).toBe(30)
  expect(new WebmentionStore(again.raw).rulesFor('ann')).toHaveLength(1)
  expect(again.raw.prepare(`SELECT mode FROM webmention_modes`).pluck().get()).toBe('hold')
  again.raw.close()
})
