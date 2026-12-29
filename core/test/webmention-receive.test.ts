import { test, expect, vi } from 'vitest'
import { createWebmentionWorker } from '../src/webmentions/worker.ts'
import type { WebmentionRouteDeps } from '../src/webmentions/routes.ts'
import { readPageResponse } from '../src/domain/read-page.ts'
import type { PageAnswer } from '../src/domain/fetch-page.ts'
import { makeTestApp, PUB } from './approval-helper.ts'

// The parser belongs in the page thread: nothing here may load it.
vi.mock('microformats-parser', () => { throw new Error('microformats-parser loaded in the main thread') })

const T = '2026-12-29T00:00:00.000Z'
const MIN = 60_000, HOUR = 60 * MIN
const JANE = 'https://jane.example/answer'
const STRANGER = 'https://stranger.example/r'

async function setup(over: Partial<WebmentionRouteDeps> = {}) {
  const wake = vi.fn()
  const t = await makeTestApp({ webmentions: { wake, ...over } })
  const raw = t.repo.raw
  const wm = t.webmentions
  const { user } = await t.me(await t.register('ann@x.test'))
  t.repo.people.stampApproved(user.id, T)
  const publish = () => t.store.createLocalPost({ author: { ...user, kind: 'local', feedUrl: null, createdAt: T, authUserId: null }, content: 'hi', replyToId: null, now: T, publicUrl: PUB }).id
  const post = publish()
  raw.prepare(`DELETE FROM webmention_jobs`).run() // the post's own notice
  const target = `${PUB}/post/${post}`
  const send = (source: string, to = target, headers: Record<string, string> = { 'x-forwarded-for': '192.0.2.1' }) =>
    t.app.request('/webmention', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams({ source, target: to }).toString() })
  const jobs = () => raw.prepare(`SELECT post_id AS postId, url, attempts, next_attempt_at AS next FROM webmention_jobs WHERE kind = 'read' ORDER BY id`).all() as
    { postId: string; url: string; attempts: number; next: string }[]
  const rows = () => raw.prepare(`SELECT source, page, site, kind, content, state FROM webmentions ORDER BY rowid`).all() as
    { source: string; page: string; site: string; kind: string; content: string; state: string }[]
  const rule = (site: string, owner: string | null = null) =>
    raw.prepare(`INSERT INTO webmention_rules (owner_id, action, covers, site, author_url, created_at) VALUES (?, 'block', 'site', ?, '', ?)`).run(owner, site, T)
  // A reply to the post, unless `link` says otherwise.
  const reply = (url: string, text = 'yes', link = target): PageAnswer =>
    ({ kind: 'page', url, html: `<div class="h-entry"><a class="u-in-reply-to" href="${link}">re</a><div class="e-content">${text}</div></div>` })

  const pages = new Map<string, PageAnswer | Error>()
  const clock = { at: Date.parse(T) }
  const fetchPage = vi.fn(async (url: string): Promise<PageAnswer> => {
    const answer = pages.get(url) ?? { kind: 'gone' as const }
    if (answer instanceof Error) throw answer
    return answer
  })
  const worker = (deps: Partial<Parameters<typeof createWebmentionWorker>[0]> = {}) =>
    createWebmentionWorker({ store: wm, publicUrl: PUB, fetchPage, readPageResponse, notify: async () => 'none', now: () => new Date(clock.at), ...deps })
  const w = worker()
  const queue = (source: string, postId = post) => wm.queueRead({ postId, source, now: new Date(clock.at).toISOString() })
  const deliver = async (source: string) => { queue(source); await w.runDue() }
  return { ...t, raw, wm, wake, user, post, publish, target, send, jobs, rows, rule, reply, pages, clock, fetchPage, worker, w, queue, deliver }
}

test('a good pair is accepted with one job, and the worker is woken', async () => {
  const s = await setup()
  const res = await s.send(JANE)
  expect([res.status, await res.json()]).toEqual([202, { ok: true }])
  await s.send(JANE)
  await s.send('HTTPS://Jane.example/answer#c2') // the same page
  expect(s.jobs()).toMatchObject([{ postId: s.post, url: JANE }])
  expect(s.wake).toHaveBeenCalledTimes(3)
})

test('a target with a query and a fragment is the post', async () => {
  const s = await setup()
  expect((await s.send(JANE, `${s.target}?utm=1#c`)).status).toBe(202)
  expect(s.jobs()).toMatchObject([{ postId: s.post }])
})

test('each thing wrong with a request is a 400 with its own sentence', async () => {
  const s = await setup()
  const long = `https://jane.example/${'a'.repeat(2048)}`
  const cases: [string, string][] = [
    ['', s.target], ['ftp://jane.example/a', s.target], [long, s.target], ['https://u:p@jane.example/a', s.target],
    [JANE, ''], [JANE, 'mailto:ann@x.test'], [JANE, `${s.target}?${'a'.repeat(2048)}`], [JANE, s.target.replace('//', '//u@')],
    [s.target, s.target], [`${PUB}/other`, s.target], ['https://rsc.test./other', s.target],
    [JANE, 'https://other.test/post/x'], [JANE, `${PUB}/u/ann`], [JANE, `${s.target}/x`], [JANE, `${PUB}/post/`],
    ...['192.0.2.7', '0xc0.0.2.7', '3221225991', '192.0.2.7.', '[2001:db8::7]', '[::ffff:192.0.2.7]'].map((host): [string, string] => [`http://${host}/a`, s.target]),
    [JANE, `${PUB}/post/nothing`], [`https://${'a.'.repeat(127)}test/x`, s.target],
  ]
  const said = new Set<string>()
  for (const [source, target] of cases) {
    const res = await s.send(source, target)
    expect([source, target, res.status]).toEqual([source, target, 400])
    said.add((await res.json() as { error: string }).error)
  }
  expect([...said].sort()).toEqual([
    'source and target are the same page',
    'source is on this site',
    'source must be an http(s) address without a password, at most 2,048 characters',
    'source must be on a site with a name, not an IP address',
    'target is not a post on this site',
    'target must be an http(s) address without a password, at most 2,048 characters',
    'that post does not take webmentions',
  ])
  expect((await s.app.request('/webmention', { method: 'POST', headers: { 'content-type': 'multipart/form-data' }, body: 'junk' })).status).toBe(400)
  expect(s.jobs()).toEqual([])
})

test.each([
  ['a guest', `UPDATE posts SET local_only = 1`],
  ['a waiting person', `UPDATE users SET approved_at = NULL`],
  ['a remote post', `UPDATE posts SET source = 'remote'`],
])('a post of %s takes no webmentions', async (_n, sql) => {
  const s = await setup()
  s.raw.prepare(sql).run()
  expect((await s.send(JANE)).status).toBe(400)
})

test.each([[PUB, 'https://www.rsc.test'], ['https://www.rsc.test', PUB]])('at %s, a page on %s is on this site', async (publicUrl, other) => {
  const s = await setup({ publicUrl })
  const res = await s.send(`${other}/u/ann`, `${publicUrl}/post/${s.post}`)
  expect([res.status, await res.json()]).toEqual([400, { error: 'source is on this site' }])
  s.pages.set(STRANGER, s.reply(`${other}/u/ann`))
  s.queue(STRANGER)
  await s.worker({ publicUrl }).runDue()
  expect(s.rows()).toEqual([])
})

test('a deleted post takes no webmentions', async () => {
  const s = await setup()
  s.store.deleteLocalPost({ postId: s.post, actor: { kind: 'author' }, now: T })
  expect((await s.send(JANE)).status).toBe(400)
})

test('when off, only a page that already has a response is read, and nobody hears the difference', async () => {
  const s = await setup()
  s.pages.set(JANE, s.reply(JANE))
  await s.deliver(JANE)
  await s.repo.setSetting('webmentions', 'off')
  for (const [source, jobs] of [[STRANGER, []], [JANE, [{ url: JANE }]]] as const) {
    const res = await s.send(source)
    expect([res.status, await res.json()]).toEqual([202, { ok: true }])
    expect(s.jobs()).toMatchObject(jobs)
  }
})

test('a blocked site is told yes, and nothing is queued', async () => {
  const s = await setup()
  s.rule('example')
  s.rule('stranger.test', s.user.id)
  expect((await s.send(JANE)).status).toBe(202)
  expect((await s.send('https://a.stranger.test/r')).status).toBe(202)
  expect(s.jobs()).toEqual([])
  expect(s.wake).not.toHaveBeenCalled()
})

test('one client gets 60 an hour for one site and 120 in all', async () => {
  const s = await setup()
  const status = async (source: string, headers?: Record<string, string>) => (await s.send(source, s.target, headers)).status
  for (let i = 0; i < 60; i++) expect(await status(`https://s${i % 3}.a.example/p${i}`)).toBe(i < 50 ? 202 : 503)
  expect(await status('https://other.a.example./p')).toBe(429) // subdomains count as one site
  expect(await status(JANE.replace('jane', 'x.a'), { 'x-forwarded-for': '192.0.2.2, 192.0.2.1' })).toBe(503)
  for (let i = 0; i < 59; i++) expect(await status(`https://b${i}.test/p`)).toBe(202)
  expect(await status('https://c.test/p')).toBe(429) // 120 taken, the refused one among them
  expect(await status('https://c.test/p', { 'x-forwarded-for': '192.0.2.2' })).toBe(202)
})

test('requests without a client address share one allowance', async () => {
  const s = await setup()
  for (let i = 0; i < 120; i++) await s.send('not an address', s.target, {})
  expect((await s.send(JANE, s.target, {})).status).toBe(429)
  expect((await s.send(JANE, s.target, { 'x-forwarded-for': 'unknown' })).status).toBe(429)
  expect((await s.send(JANE)).status).toBe(202)
})

// True when `second` finds the allowance `first` used up.
async function shared(first: string, second: string) {
  const s = await setup()
  for (let i = 0; i < 120; i++) await s.send('not an address', s.target, { 'x-forwarded-for': first })
  return (await s.send(JANE, s.target, { 'x-forwarded-for': second })).status === 429
}

test.each([
  ['two addresses of one /64', '2001:db8:0:1::1', '2001:0DB8:0000:0001:ffff:ffff:ffff:ffff', true],
  ['two /64s', '2001:db8:0:1::1', '2001:db8:0:2::1', false],
  ['the mapped form and IPv4', '::ffff:192.0.2.9', '192.0.2.9', true],
  ['two mapped addresses', '::ffff:192.0.2.9', '::ffff:192.0.2.10', false],
  ['two zone names', 'fe80::1%eth0', 'fe80::2%eth1', true],
  ['junk and other junk', 'nonsense', 'other nonsense', true],
])('the allowance of %s', async (_n, first, second, same) => {
  expect(await shared(first, second)).toBe(same)
})

test('a browser gets a page with the sentence and a way back, everything else JSON', async () => {
  const s = await setup()
  const visit = async (source: string, to = s.target) => {
    const res = await s.send(source, to, { accept: 'text/html,application/xhtml+xml', 'x-forwarded-for': '192.0.2.1' })
    expect(res.headers.get('content-type')?.toLowerCase()).toBe('text/html; charset=utf-8')
    const body = await res.text()
    expect(body).not.toMatch(/<script/i)
    return [res.status, body.match(/<p>(.*?)<\/p>/)![1], [...body.matchAll(/href="([^"]*)"/g)].map((m) => m[1])]
  }
  // The target as sent is never repeated, only the post that was found.
  expect(await visit(JANE, `${s.target}?x="><script>`)).toEqual([202, 'Thank you. Your page will be read shortly.', [s.target]])
  s.wm.setMode(s.user.id, 'off')
  expect(await visit(STRANGER)).toEqual([202, 'Thank you. Your page will be read shortly.', [s.target]])
  const site = `${PUB}/`
  expect(await visit(`${PUB}/x`)).toEqual([400, 'That address is on this site. Give the address of your own page.', [s.target]])
  expect(await visit('')).toEqual([400, 'That is not a web address.', [s.target]])
  expect(await visit(JANE, `${PUB}/post/"><script>`)).toEqual([400, 'This post does not take responses from other sites.', [site]])
  expect(await visit(JANE, 'https://evil.example/post/1')).toEqual([400, 'That is not a post on this site.', [site]])
  expect(await visit(s.target)).toEqual([400, 'That is the post itself. Give the address of your own page.', [s.target]])
  expect(await (await s.send(`${PUB}/x`)).json()).toEqual({ error: 'source is on this site' })
})

test('no session is read', async () => {
  const s = await setup()
  const session = vi.spyOn(s.auth.api, 'getSession')
  expect((await s.send(JANE)).status).toBe(202)
  expect(session).not.toHaveBeenCalled()
})

test('without a public URL there is no such address', async () => {
  const s = await setup({ publicUrl: null })
  expect((await s.send(JANE)).status).toBe(404)
  expect(s.jobs()).toEqual([])
})

test('an oversized form is refused', async () => {
  const s = await setup()
  expect((await s.send(`https://jane.example/${'a'.repeat(70_000)}`)).status).toBe(413)
})

test('a reply is read and stored under the site of the final address', async () => {
  const s = await setup()
  s.pages.set(STRANGER, s.reply('https://Jane.example./answer#top'))
  await s.deliver(STRANGER)
  expect(s.rows()).toEqual([{ source: STRANGER, page: 'https://jane.example./answer', site: 'jane.example', kind: 'reply', content: 'yes', state: 'waiting' }])
  expect(s.jobs()).toEqual([])
})

test.each([['a blocked site', 'https://bad.test/a'], ['its www. name', 'https://www.bad.test/a'], ['this site', `${PUB}/u/ann`], ['an address too long', `https://jane.example/${'a'.repeat(2048)}`], ['an IPv4 address', 'http://192.0.2.7/a'], ['an IPv6 address', 'http://[2001:db8::7]/a']])(
  'a redirect to %s is dropped', async (_n, final) => {
    const s = await setup()
    s.rule('bad.test', s.user.id)
    s.pages.set(STRANGER, s.reply(final))
    await s.deliver(STRANGER)
    expect([s.rows(), s.jobs()]).toEqual([[], []])
  })

test.each([['gone', { kind: 'gone' as const }], ['without the link', { kind: 'page' as const, url: JANE, html: '<p>moved on</p>' }]])(
  'a page that is %s loses its response', async (_n, answer) => {
    const s = await setup()
    s.pages.set(JANE, s.reply(JANE))
    await s.deliver(JANE)
    s.pages.set(JANE, answer)
    await s.deliver(JANE)
    expect([s.rows(), s.jobs()]).toEqual([[], []])
  })

test('an address that led elsewhere and fails sends us to read that page', async () => {
  const s = await setup()
  s.pages.set(STRANGER, s.reply(JANE))
  await s.deliver(STRANGER)
  s.pages.set(STRANGER, { kind: 'gone' })
  s.pages.set(JANE, s.reply(JANE, 'still'))
  await s.deliver(STRANGER)
  expect(s.jobs()).toMatchObject([{ url: JANE }])
  expect(await s.w.runDue()).toBe(1)
  expect(s.rows()).toMatchObject([{ source: STRANGER, page: JANE, content: 'still' }])
  expect(s.jobs()).toEqual([])
})

test('when that page finds no room, the failed address is tried again', async () => {
  const s = await setup()
  s.pages.set(STRANGER, s.reply(JANE))
  await s.deliver(STRANGER)
  s.pages.set(STRANGER, { kind: 'gone' })
  s.queue(STRANGER)
  for (let i = 0; i < 50; i++) s.queue(`https://s${i}.jane.example/p`)
  await s.w.runDue()
  expect(s.jobs().find((j) => j.url === STRANGER)).toMatchObject({ attempts: 1 })
})

test.each([['first', [STRANGER, JANE]], ['later', [JANE, STRANGER]]])(
  'a stranger\'s redirect to Jane\'s reply, recorded %s, that then answers 410: her response stays', async (_n, order) => {
    const s = await setup()
    s.pages.set(JANE, s.reply(JANE))
    s.pages.set(STRANGER, s.reply(JANE))
    for (const source of order) await s.deliver(source)
    s.pages.set(STRANGER, { kind: 'gone' })
    await s.deliver(STRANGER)
    await s.w.runDue()
    expect(s.rows()).toMatchObject([{ page: JANE, content: 'yes' }])
    expect(s.jobs()).toEqual([])
  })

test('a stranger who sends Jane\'s reply with another target changes nothing, stored or still queued', async () => {
  const s = await setup()
  s.pages.set(JANE, s.reply(JANE))
  await s.send(JANE)
  await s.send(JANE, `${s.target}?x`)
  s.clock.at = Date.now() + 1000
  await s.w.runDue()
  expect(s.rows()).toMatchObject([{ kind: 'reply' }])
  await s.send(JANE, `${s.target}?x`)
  s.clock.at = Date.now() + 1000
  await s.w.runDue()
  expect(s.rows()).toMatchObject([{ kind: 'reply', content: 'yes' }])
})

test('a refused page changes nothing', async () => {
  const s = await setup()
  s.pages.set(JANE, s.reply(JANE))
  await s.deliver(JANE)
  s.pages.set(JANE, { kind: 'refused', why: 'no' })
  await s.deliver(JANE)
  expect(s.rows()).toMatchObject([{ content: 'yes' }])
  expect(s.jobs()).toEqual([])
})

test('an unreachable page is tried again on the schedule, then given up; what is stored stays', async () => {
  const s = await setup()
  s.pages.set(JANE, s.reply(JANE))
  await s.deliver(JANE)
  s.pages.set(JANE, { kind: 'unreachable', why: 'no answer' })
  s.queue(JANE)
  for (const wait of [15 * MIN, HOUR, 4 * HOUR, 12 * HOUR, 24 * HOUR]) {
    expect(await s.w.runDue()).toBe(1)
    expect(s.jobs()[0].next).toBe(new Date(s.clock.at + wait).toISOString())
    s.clock.at += wait - 1
    expect(await s.w.runDue()).toBe(0)
    s.clock.at += 1
  }
  expect(await s.w.runDue()).toBe(1)
  expect(s.jobs()).toEqual([])
  expect(s.rows()).toMatchObject([{ content: 'yes' }])
})

test.each([
  ['the post is gone', (s: Awaited<ReturnType<typeof setup>>) => s.store.deleteLocalPost({ postId: s.post, actor: { kind: 'author' }, now: T })],
  ['the site has been blocked', (s: Awaited<ReturnType<typeof setup>>) => s.rule('jane.example', s.user.id)],
])('an unreachable page is not tried again when %s', async (_n, happen) => {
  const s = await setup()
  s.pages.set(JANE, { kind: 'unreachable', why: 'no answer' })
  s.queue(JANE)
  happen(s)
  await s.w.runDue()
  expect(s.jobs()).toEqual([])
})

test('an unreachable page with a response is tried again while its owner is not visible', async () => {
  const s = await setup()
  s.pages.set(JANE, s.reply(JANE))
  await s.deliver(JANE)
  s.raw.prepare(`UPDATE users SET approved_at = NULL`).run()
  s.pages.set(JANE, { kind: 'unreachable', why: 'no answer' })
  await s.deliver(JANE)
  expect(s.jobs()).toMatchObject([{ attempts: 1 }])
})

test('a page nested too deep for the parser is dropped, not tried again', async () => {
  const s = await setup()
  s.pages.set(JANE, s.reply(JANE, '<i class="h-card"><b class="p-name">'.repeat(20_000)))
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  await s.deliver(JANE)
  expect([s.jobs(), s.rows(), log.mock.calls]).toEqual([[], [], []])
  log.mockRestore()
})

test('a page too large to read is dropped', async () => {
  const s = await setup()
  s.pages.set(JANE, { kind: 'page', url: JANE, html: 'x'.repeat(2 * 1024 * 1024 + 1) })
  await s.deliver(JANE)
  expect(s.jobs()).toEqual([])
})

test('a page that uses up the thread\'s memory is dropped', async () => {
  const s = await setup()
  s.pages.set(JANE, s.reply(JANE))
  s.queue(JANE)
  const full = Object.assign(new Error('Worker terminated due to reaching memory limit'), { code: 'ERR_WORKER_OUT_OF_MEMORY' })
  await s.worker({ readPageResponse: async () => { throw full } }).runDue()
  expect(s.jobs()).toEqual([])
})

test('a page the thread fails to read for another reason is tried again, and logged', async () => {
  const s = await setup()
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  s.pages.set(JANE, s.reply(JANE))
  s.queue(JANE)
  await s.worker({ readPageResponse: async () => { throw new Error('web page could not be read') } }).runDue()
  expect(s.jobs()).toMatchObject([{ attempts: 1 }])
  expect(log).toHaveBeenCalledWith('webmention job failed:', 'web page could not be read')
  log.mockRestore()
})

test('a page that stalls the thread is dropped', async () => {
  const s = await setup()
  s.pages.set(JANE, s.reply(JANE))
  const w = s.worker({ readPageResponse: (html, url, post) => readPageResponse(html, url, post, { limitMs: 1 }) })
  s.queue(JANE)
  await w.runDue()
  expect([s.rows(), s.jobs()]).toEqual([[], []])
})

test('a post deleted meanwhile drops the job', async () => {
  const s = await setup()
  s.pages.set(JANE, s.reply(JANE))
  s.queue(JANE)
  s.store.deleteLocalPost({ postId: s.post, actor: { kind: 'author' }, now: T })
  await s.w.runDue()
  expect([s.rows(), s.jobs()]).toEqual([[], []])
})

test('the same pair sent during the fetch is read again', async () => {
  const s = await setup()
  s.pages.set(JANE, s.reply(JANE, 'old'))
  s.queue(JANE)
  s.fetchPage.mockImplementationOnce(async () => { s.queue(JANE); return s.reply(JANE, 'old') })
  await s.w.runDue()
  s.pages.set(JANE, s.reply(JANE, 'new'))
  s.clock.at += 1
  expect(await s.w.runDue()).toBe(1)
  expect(s.rows()).toMatchObject([{ content: 'new' }])
})

// Fetches that stay open until let go.
function held() {
  const open: (() => void)[] = []
  const fetchPage = vi.fn((_url: string) => new Promise<PageAnswer>((done) => open.push(() => done({ kind: 'refused', why: 'x' }))))
  return { open, fetchPage }
}

test('four fetches at once, never five, and the next starts when one ends', async () => {
  vi.useFakeTimers()
  try {
    const s = await setup()
    const h = held()
    const w = s.worker({ fetchPage: h.fetchPage })
    for (let i = 0; i < 6; i++) s.queue(`https://s${i}.test/p`)
    w.start()
    expect(h.fetchPage).toHaveBeenCalledTimes(4)
    void w.runDue() // a wake while all are busy
    expect(h.fetchPage).toHaveBeenCalledTimes(4)
    h.open.shift()!()
    await vi.advanceTimersByTimeAsync(0)
    expect(h.fetchPage).toHaveBeenCalledTimes(5)
    for (let i = 0; i < 3; i++) {
      h.open.splice(0).forEach((go) => go())
      await vi.advanceTimersByTimeAsync(0)
    }
    expect(s.jobs()).toEqual([])
    // Later news is found by the timer alone.
    s.queue('https://late.test/p')
    await vi.advanceTimersByTimeAsync(15_000)
    expect(h.fetchPage).toHaveBeenCalledTimes(7)
    h.open.splice(0).forEach((go) => go())
    await w.stop()
  } finally {
    vi.useRealTimers()
  }
})

test('stop waits for the running ones and starts nothing more', async () => {
  const s = await setup()
  const h = held()
  const w = s.worker({ fetchPage: h.fetchPage })
  for (let i = 0; i < 5; i++) s.queue(`https://s${i}.test/p`)
  w.start()
  let stopped = false
  const stop = w.stop().then(() => { stopped = true })
  await Promise.resolve()
  expect(stopped).toBe(false)
  h.open.forEach((go) => go())
  await stop
  expect(h.fetchPage).toHaveBeenCalledTimes(4)
  expect(await w.runDue()).toBe(0)
  expect(s.jobs()).toHaveLength(1)
})

test('a job that throws is tried again and does not stop the others', async () => {
  const s = await setup()
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  s.pages.set(STRANGER, new Error('boom'))
  s.pages.set(JANE, s.reply(JANE))
  s.queue(STRANGER)
  s.queue(JANE)
  expect(await s.w.runDue()).toBe(2)
  expect(s.rows()).toHaveLength(1)
  expect(s.jobs()).toMatchObject([{ url: STRANGER, attempts: 1 }])
  expect(log).toHaveBeenCalled()
  log.mockRestore()
})

test('a database that fails does not crash the worker', async () => {
  const s = await setup()
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  s.queue(JANE)
  s.fetchPage.mockImplementationOnce(async () => { s.raw.close(); return { kind: 'gone' } })
  await expect(s.w.runDue()).resolves.toBe(1)
  await expect(s.w.runDue()).resolves.toBe(0)
  expect(log).toHaveBeenCalled()
  log.mockRestore()
})

// The address no longer leads to the page it did, wherever it leads now.
test.each([['a blocked site', 'https://bad.test/a'], ['this site', `${PUB}/u/ann`], ['an address too long', `https://jane.example/${'a'.repeat(2048)}`]])(
  'a response\'s own address that now leads to %s loses it', async (_n, final) => {
    const s = await setup()
    s.pages.set(JANE, s.reply(JANE))
    await s.deliver(JANE)
    s.rule('bad.test', s.user.id)
    s.pages.set(JANE, s.reply(final))
    await s.deliver(JANE)
    expect([s.rows(), s.jobs()]).toEqual([[], []])
  })

test('a page read after its own site was blocked has not moved: a hidden response keeps its text', async () => {
  const s = await setup()
  s.pages.set(JANE, s.reply(JANE))
  await s.deliver(JANE)
  s.raw.prepare(`UPDATE webmentions SET state = 'hidden'`).run()
  s.rule('jane.example', s.user.id)
  await s.deliver(JANE)
  expect(s.rows()).toMatchObject([{ page: JANE, content: 'yes' }])
})

test('one IPv6 /48 gets 600 an hour, whatever its /64s; another /48 and IPv4 are not concerned', async () => {
  const s = await setup()
  const from = (address: string) => s.send('not an address', s.target, { 'x-forwarded-for': address })
  for (let i = 0; i < 600; i++) expect((await from(`2001:db8:1:${i % 6}::${i + 1}`)).status).toBe(400)
  expect((await from('2001:db8:1:ffff::1')).status).toBe(429)
  expect((await from('2001:db8:2::1')).status).toBe(400)
  expect((await from('::ffff:192.0.2.9')).status).toBe(400)
})

test('one site gets 600 an hour over all clients, subdomains together', async () => {
  const s = await setup()
  const about = (host: string, i: number) => s.send(`https://${host}/p`, s.target, { 'x-forwarded-for': `192.0.2.${i}` })
  for (let i = 0; i < 600; i++) expect((await about(`s${i % 7}.big.example`, i % 12)).status).toBe(202)
  const res = await about('big.example', 99)
  expect([res.status, await res.json()]).toEqual([429, { error: 'Too many webmentions about that site. Try again in an hour.' }])
  expect((await about('other.test', 99)).status).toBe(202)
})

test('one IPv6 /48 cannot use up a shared ending', async () => {
  const s = await setup()
  const from = (address: string, source: string) => s.send(source, s.target, { 'x-forwarded-for': address })
  expect((await from('2001:db8:1:ffff::1', 'https://other.example/p')).status).toBe(202)
  const status = []
  for (let n = 0; n < 9; n++) for (let i = 0; i < 60; i++) status.push((await from(`2001:db8:1:${n}::1`, `https://nobody.co.uk/${n}-${i}`)).status)
  expect([status.slice(0, 120).includes(429), status.slice(120).every((x) => x === 429)]).toEqual([false, true])
  expect((await from('2001:db8:1:ffff::1', 'https://other.example/p2')).status).toBe(202) // elsewhere it may go on
  expect((await from('198.51.100.7', 'https://honest.co.uk/p')).status).not.toBe(429)
})

test('only what names a post that takes responses uses up a site\'s share; the client pays for all', async () => {
  const s = await setup()
  const from = (i: number, to: string) => s.send('https://jane.example/x', to, { 'x-forwarded-for': `192.0.2.${i}` })
  for (let i = 0; i < 660; i++) expect((await from(i % 6, i % 2 ? `${PUB}/post/nothing` : `${PUB}/about`)).status).toBe(400)
  for (let i = 0; i < 60; i++) await from(i % 6, 'nonsense')
  for (let i = 0; i < 6; i++) expect((await from(i, 'nonsense')).status).toBe(429) // 120 each
  expect((await from(9, s.target)).status).toBe(202)
})

test('a member who takes no responses uses up places like any other, so nobody hears the difference', async () => {
  const s = await setup()
  s.wm.setMode(s.user.id, 'off')
  const status = []
  for (let i = 0; i < 61; i++) status.push((await s.send(`https://jane.example/${i}`)).status)
  expect(status).toEqual([...Array(60).fill(202), 429])
})
