import { test, expect, vi } from 'vitest'
import { createAcquisition } from '../src/logical/acquisition.ts'
import { drainReconciliation } from '../src/logical/reconcile.ts'
import type { PageAnswer } from '../src/domain/fetch-page.ts'
import { readPageEndpoint } from '../src/domain/read-page.ts'
import { createSender, endpointFromLink, linksIn } from '../src/webmentions/send.ts'
import { createWebmentionWorker } from '../src/webmentions/worker.ts'
import { makeTestApp, PUB } from './approval-helper.ts'

// The parser belongs in the page thread: nothing here may load it.
vi.mock('microformats-parser', () => { throw new Error('microformats-parser loaded in the main thread') })

const T = '2026-12-29T00:00:00.000Z'
const SEC = 1000, MIN = 60 * SEC, HOUR = 60 * MIN
const A = 'https://a.example/one', B = 'https://b.example/two'
type Send = ReturnType<typeof createSender>
type Row = { postId: string; url: string; state: string; attempts: number; next: string; error: string | null; told: number }

async function setup() {
  const t = await makeTestApp()
  const raw = t.repo.raw
  const wm = t.webmentions
  const clock = { at: Date.parse(T) }
  const now = () => new Date(clock.at).toISOString()
  const person = async (name: string, approved = true) => {
    const cookie = await t.register(`${name}@x.test`)
    const { user } = await t.me(cookie)
    if (approved) t.repo.people.stampApproved(user.id, T)
    return { ...user, cookie }
  }
  const ann = await person('ann')
  const post = (content: string, replyToId: string | null = null, over: { author?: typeof ann; publicUrl?: string | null; answersPage?: string } = {}): string =>
    t.store.createLocalPost({ author: { ...(over.author ?? ann), kind: 'local', feedUrl: null, createdAt: T, authUserId: null }, content, replyToId, now: now(), publicUrl: over.publicUrl === undefined ? PUB : over.publicUrl, answersPage: over.answersPage }).id
  const edit = (postId: string, content: string) => t.store.editLocalPost({ postId, authorId: ann.id, content, now: now() })
  const remove = (postId: string) => t.store.deleteLocalPost({ postId, actor: { kind: 'author' }, now: now() })
  const jobs = (kind: string) => raw.prepare(`SELECT post_id AS postId, url, state, attempts, next_attempt_at AS next, error, told FROM webmention_jobs WHERE kind = ? ORDER BY id`).all(kind) as Row[]
  const rule = (covers: 'site' | 'person', about: string, owner: string | null = null) =>
    raw.prepare(`INSERT INTO webmention_rules (owner_id, action, covers, site, author_url, created_at) VALUES (?, 'block', ?, ?, ?, ?)`)
      .run(owner, covers, covers === 'site' ? about : '', covers === 'person' ? about : '', T)

  const notify = vi.fn<Send>(async (_source, target, mayPost) => (mayPost(target, target) ? 'sent' : 'stopped'))
  const fetchPage = vi.fn(async (_url: string): Promise<PageAnswer> => ({ kind: 'refused', why: 'x' }))
  const w = createWebmentionWorker({ store: wm, publicUrl: PUB, fetchPage, readPageResponse: async () => null, notify, now: () => new Date(clock.at) })
  const drain = async () => { while (await w.runDue()) { /* until nothing is due */ } }
  // Everything due that much later. Returns the targets told, and forgets them.
  const after = async (ms: number) => {
    clock.at += ms
    await drain()
    return told()
  }
  const told = () => notify.mock.calls.splice(0).map(([, target]) => target)
  const queueSend = (n: number, url: (i: number) => string, postId: string) => {
    const put = raw.prepare(`INSERT INTO webmention_jobs (kind, post_id, url, next_attempt_at) VALUES ('send', ?, ?, ?)`)
    raw.transaction(() => { for (let i = 0; i < n; i++) put.run(postId, url(i), now()) })()
  }
  return { ...t, raw, wm, clock, now, person, ann, post, edit, remove, jobs, rule, notify, fetchPage, w, drain, after, told, queueSend }
}
type S = Awaited<ReturnType<typeof setup>>

async function remoteItem(s: S, link: string): Promise<string> {
  s.raw.prepare(
    `INSERT INTO remote_sources_v2 (id, canonical_url, attribution_mode, operation, governance, provenance, provenance_note, admin_retained, created_at)
     VALUES ('blog', 'https://blog.test/feed', 'single_publisher', 'enabled', 'allowed', 'admin_federation', NULL, 0, ?)`,
  ).run(T)
  const feed = `<?xml version="1.0"?><rss version="2.0"><channel><title>Blog</title><item><guid isPermaLink="false">tag:1</guid><link>${link}</link><title>t</title><description>d</description></item></channel></rss>`
  const engine = createAcquisition({ db: s.db, fetchFn: (async () => new Response(feed)) as unknown as typeof fetch, lookupFn: async () => [{ address: '93.184.216.34' }], now: () => T })
  await engine.acquireSource('blog', { kind: 'scheduled' }, undefined)
  drainReconciliation({ store: s.store, now: () => T })
  return s.raw.prepare(`SELECT logical_item_id FROM logical_identity_keys_v2 WHERE key = ?`).pluck().get(link) as string
}
// A shown response to the post.
function response(s: S, postId: string, page: string, authorUrl = ''): void {
  s.wm.apply({ postId, source: page, read: { kind: 'reply', page, site: new URL(page).hostname, authorName: 'Al', authorUrl, content: 'x', publishedAt: T }, now: T })
  s.raw.prepare(`UPDATE webmentions SET state = 'shown' WHERE page = ?`).run(page)
}

// --- whom to tell ---

test('the links of a text: only <a>, only http(s), in order, each once, as written', () => {
  expect(linksIn(
    '<p><a href="https://B.example/x?a=1&amp;b=2#c">1</a> <a href="http://a.example">2</a><a href="https://b.example/x?a=1&amp;b=2">again</a>'
    + '<img src="https://img.example/i.png"><a href="mailto:a@b.example">m</a><a href="/here">h</a><a href="https://u:p@c.example/">c</a><a>no</a>'
    + '<code>https://code.example/</code><blockquote><p><a href="https://deep.example/">d</a></p></blockquote></p>',
  )).toEqual(['https://B.example/x?a=1&b=2#c', 'http://a.example', 'https://deep.example/'])
  expect(linksIn(`${'a<br>'.repeat(200_000)}<a href="${A}">x</a>`)).toEqual([A])
})

test('a mention is no target, on any site; what only looks a little like one is', () => {
  const link = (text: string, href: string) => `<a href="${href}" rel="noreferrer">${text}</a>`
  const mentions = [['@bob', 'https://peer.example/u/bob'], ['@Bob', 'http://PEER.example:8080/u/bOB'], ['@<em>bob</em>', 'https://x.example/u/bob']]
  const links = [
    ['@bob', 'https://bob.example/'], ['Bob', 'https://x.example/u/bob'], ['@bob', 'https://x.example/u/ann'],
    ['see @bob', 'https://y.example/u/bob'], ['@bob', 'https://x.example/u/bob/'], ['@bob', 'https://x.example/u/bob/following'],
  ]
  expect(linksIn([...mentions, ...links].map(([text, href]) => link(text, href)).join(' '))).toEqual(links.map(([, href]) => href))
  // The same address as a mention and as an ordinary link.
  expect(linksIn(link('@bob', 'https://x.example/u/bob') + link('Bob', 'https://x.example/u/bob'))).toEqual(['https://x.example/u/bob'])
})

test('mentions use none of the 20 places', async () => {
  const s = await setup()
  const links = Array.from({ length: 20 }, (_, i) => `https://h${i}.example/`)
  s.post(`@${s.ann.handle} [@bob](https://peer.example/u/bob) ${links.join(' ')}`)
  expect(await s.after(30 * SEC)).toEqual(links)
})

test('an edit that changes nothing tells nobody again, also as the form shows it', async () => {
  const s = await setup()
  const name = `@${s.ann.handle}`
  const id = s.post(`${name} ${A}`)
  expect(await s.after(30 * SEC)).toEqual([A])
  const stored = s.raw.prepare(`SELECT content FROM posts WHERE id = ?`).pluck().get(id) as string
  expect(stored).toBe(`[${name}](${PUB}/u/${s.ann.handle}) ${A}`)
  for (const text of [stored, `${name} ${A}`]) {
    expect(s.edit(id, text).unchanged).toBe(true)
    expect(s.jobs('expand')).toEqual([])
  }
  s.edit(id, `${name} ${A} ${B}`)
  expect(s.jobs('expand')).toHaveLength(1)
})

test('a post tells what it links: not this site, code or pictures, each page once', async () => {
  const s = await setup()
  const id = s.post(`[one](${A}) ${B} [again](${A}#x) ${PUB}/post/x https://rsc.test./u/ann https://www.rsc.test/x ![p](https://img.example/i.png) \`https://c1.example/\`\n\n\`\`\`\nhttps://c2.example/\n\`\`\`\n`)
  expect(await s.after(30 * SEC - 1)).toEqual([])
  expect(await s.after(1)).toEqual([A, B])
  expect(s.jobs('expand')).toEqual([])
  expect(s.jobs('send')).toMatchObject([{ postId: id, url: A, state: 'done' }, { url: B, state: 'done' }])
})

test('the source is the post\'s address, the target what the page shows as replied to', async () => {
  const s = await setup()
  const parent = await remoteItem(s, 'https://blog.test/p')
  const reply = s.post(`see ${A} and https://blog.test/p`, parent)
  s.clock.at += 30 * SEC
  await s.drain()
  expect(s.notify.mock.calls).toEqual([[`${PUB}/post/${reply}`, 'https://blog.test/p', expect.any(Function)], [`${PUB}/post/${reply}`, A, expect.any(Function)]])
  const shown = s.store.snapshot((tx) => tx.projectItem(reply, { localAccountId: null, activeSourceIds: [] }))!.replyAddress
  expect(s.told()[0]).toBe(shown)
})

test('a reply to a post whose link has a # names it with the #, as its page does', async () => {
  const s = await setup()
  const parent = await remoteItem(s, 'https://blog.test/day')
  s.raw.prepare(`UPDATE observation_versions_v2 SET canonical_material = CAST(json_set(CAST(canonical_material AS TEXT), '$.link', 'https://blog.test/day#a1') AS BLOB)`).run()
  const reply = s.post('indeed, see https://blog.test/day#a1', parent)
  s.clock.at += 30 * SEC
  await s.drain()
  expect(s.told()).toEqual(['https://blog.test/day#a1'])
  expect(s.store.snapshot((tx) => tx.projectItem(reply, { localAccountId: null, activeSourceIds: [] }))!.replyAddress).toBe('https://blog.test/day#a1')
})

test('an answer tells the page of the response; a reply to a post here tells nobody', async () => {
  const s = await setup()
  const root = s.post('root')
  response(s, root, A)
  s.post('answer', root, { answersPage: A })
  s.post('reply', root)
  expect(await s.after(30 * SEC)).toEqual([A])
})

test('at most 20, the reply address first, and at most 100 remembered for one post', async () => {
  const s = await setup()
  const parent = await remoteItem(s, 'https://blog.test/p')
  const links = (from: number, n: number) => Array.from({ length: n }, (_, i) => `https://h${from + i}.example/`)
  // What is not told uses up no place.
  const id = s.post([`${PUB}/x`, ...links(0, 25)].join(' '), parent)
  expect(await s.after(30 * SEC)).toEqual(['https://blog.test/p', ...links(0, 19)])
  for (let i = 1; i <= 5; i++) { s.edit(id, links(100 * i, 20).join(' ')); await s.after(HOUR) }
  expect(s.jobs('send')).toHaveLength(100)
  expect(s.jobs('send').slice(0, 20).map((j) => j.url)).toEqual(['https://blog.test/p', ...links(0, 19)])
})

test('two edits within 30 seconds go out once, as last written', async () => {
  const s = await setup()
  const id = s.post(A)
  s.clock.at += 20 * SEC
  s.edit(id, `${A} ${B}`)
  expect(await s.after(20 * SEC)).toEqual([])
  expect(await s.after(10 * SEC)).toEqual([A, B])
  s.edit(id, A)
  s.edit(id, B)
  expect(await s.after(31 * SEC)).toEqual([A, B]) // A because it was told before
  expect(await s.after(HOUR)).toEqual([])
})

test('an edit while the notice is on its way is sent after it, whatever became of the first', async () => {
  for (const result of ['sent', { later: 'HTTP 500' }, { failed: 'HTTP 400' }] as const) {
    const s = await setup()
    const id = s.post(A)
    s.clock.at += 30 * SEC
    await s.w.runDue()
    let arrive = () => {}
    s.notify.mockImplementationOnce(() => new Promise((done) => { arrive = () => done(result) }))
    const running = s.w.runDue()
    expect(s.told()).toEqual([A])
    s.edit(id, `${A} new`)
    s.clock.at += 30 * SEC
    await s.w.runDue()
    expect(await s.w.runDue()).toBe(0) // not twice at the same time
    arrive()
    await running
    expect(s.jobs('send')).toMatchObject([{ state: 'pending', attempts: 0, error: null }])
    expect(await s.after(0)).toEqual([A])
    expect(s.jobs('send')).toMatchObject([{ state: 'done' }])
  }
})

test('expanded again within the same millisecond, a running notice is still followed by another', async () => {
  const s = await setup()
  s.post(A)
  s.clock.at += 30 * SEC
  await s.w.runDue()
  const [job] = s.wm.dueJobs(s.now(), 1, new Set())
  s.wm.expand(job.postId, [A], s.now())
  s.wm.finishJob(job)
  expect(s.jobs('send')).toMatchObject([{ state: 'pending' }])
})

test('deleting tells exactly those told before', async () => {
  const s = await setup()
  const id = s.post(`${A} ${B}`)
  await s.after(30 * SEC)
  s.edit(id, 'nothing')
  await s.after(30 * SEC)
  s.edit(id, 'https://never.example/')
  s.remove(id)
  s.told()
  s.clock.at += 31 * SEC
  await s.drain()
  expect(s.notify.mock.calls).toEqual([[`${PUB}/post/${id}`, A, expect.any(Function)], [`${PUB}/post/${id}`, B, expect.any(Function)]])
  s.wm.sweep(s.now())
  expect([...s.jobs('expand'), ...s.jobs('send')]).toEqual([])
})

test('a post deleted before its first notice tells nobody', async () => {
  const s = await setup()
  s.remove(s.post(A))
  expect(await s.after(HOUR)).toEqual([])
})

test.each([
  ['an administrator\'s removal', async (s: S, id: string) => { expect((await s.send('DELETE', `/admin/posts/${id}`, await s.admin(), { category: 'spam' })).status).toBe(200) }],
  ['account deletion', async (s: S) => { expect((await s.send('DELETE', `/admin/users/${s.ann.handle}`, await s.admin())).status).toBe(200) }],
])('%s tells those told before', async (_n, happen) => {
  const s = await setup()
  const id = s.post(A)
  await s.after(30 * SEC)
  await happen(s, id)
  s.clock.at = Date.now() // the request stamps the job by the real clock, and may take a while
  expect(s.raw.prepare(`SELECT 1 FROM posts WHERE id = ?`).get(id)).toBeUndefined()
  expect(await s.after(31 * SEC)).toEqual([A])
})

test('the job is part of the write: rolled back, there is none', async () => {
  const s = await setup()
  const id = s.post(A)
  s.raw.prepare(`DELETE FROM webmention_jobs`).run()
  for (const write of [() => { s.post(B) }, () => { s.edit(id, B) }, () => { s.remove(id) }]) {
    expect(() => s.db.write(() => { write(); expect(s.jobs('expand')).toHaveLength(1); throw new Error('no') })).toThrow('no')
    expect(s.jobs('expand')).toEqual([])
  }
})

test('nothing is queued for a guest\'s post or one without a public address', async () => {
  const s = await setup()
  const { user } = await s.me(await s.guest())
  for (const id of [s.post(A, null, { author: { ...user, cookie: '' } }), s.post(A, null, { publicUrl: null })]) {
    s.edit(id, B)
    s.remove(id)
  }
  expect(s.jobs('expand')).toEqual([])
})

test('a waiting post queues nothing until it is approved', async () => {
  const s = await setup()
  const bob = await s.person('bob', false)
  expect((await s.send('POST', '/posts', bob.cookie, { content: A })).status).toBe(202)
  expect(s.jobs('expand')).toEqual([])
  const [held] = s.repo.people.listHeld(bob.id)
  await s.service.approvePerson({ userId: bob.id, handle: bob.handle, displayName: bob.displayName, postIds: [held.id], profileUpdatedAt: null })
  s.clock.at = Date.now()
  expect(await s.after(31 * SEC)).toEqual([A])
})

test('nothing is sent while the author is not visible', async () => {
  const s = await setup()
  s.post(A)
  s.raw.prepare(`UPDATE users SET approved_at = NULL`).run()
  expect(await s.after(30 * SEC)).toEqual([])
})

test('a post from before is sent only once edited, and tells nobody when deleted', async () => {
  const s = await setup()
  const old = s.post(A), other = s.post(A)
  s.raw.prepare(`DELETE FROM webmention_jobs`).run() // as before the upgrade
  expect(await s.after(HOUR)).toEqual([])
  s.edit(old, `${A} edited`)
  s.remove(other)
  await s.after(30 * SEC)
  expect(s.jobs('send').map((j) => [j.postId, j.url])).toEqual([[old, A]])
})

test.each([
  ['a site, by the admin', (s: S) => s.rule('site', 'a.example')],
  ['a site, by the author', (s: S) => s.rule('site', 'a.example', s.ann.id)],
  ['the person whose page it is', (s: S) => s.rule('person', 'a.example/one', s.ann.id)],
])('whoever is blocked is not told, but hears of the deletion: %s', async (_n, block) => {
  const s = await setup()
  const id = s.post(A)
  await s.after(30 * SEC)
  block(s)
  s.edit(id, `${A} ${B}`)
  s.post(`${A} other`)
  expect(await s.after(30 * SEC)).toEqual([B])
  expect(s.jobs('send').filter((j) => j.url === A)).toHaveLength(1) // the second post never told it
  s.remove(id)
  expect((await s.after(30 * SEC)).sort()).toEqual([A, B])
})

test('a person known from their response is not told once blocked; another member\'s block does not count', async () => {
  const s = await setup()
  const root = s.post('root')
  response(s, root, A, 'https://al.example/')
  const answer = s.post('answer', root, { answersPage: A })
  s.rule('person', 'al.example', (await s.person('bob')).id)
  expect(await s.after(30 * SEC)).toEqual([A])
  s.rule('person', 'al.example', s.ann.id)
  s.edit(answer, 'edited')
  expect(await s.after(30 * SEC)).toEqual([])
})

test('a block made while a notice waits holds it back', async () => {
  const s = await setup()
  s.post(A)
  s.notify.mockResolvedValueOnce({ later: 'HTTP 500' })
  expect(await s.after(30 * SEC)).toEqual([A])
  s.rule('site', 'a.example')
  expect(await s.after(HOUR)).toEqual([])
})

test('whoever a redirect leads to is not told while blocked; a deletion still reaches a page that was told', async () => {
  const s = await setup()
  const to = (page: string) => s.notify.mockImplementationOnce(async (_s, _t, mayPost) => (mayPost(page, page) ? 'sent' : 'stopped'))
  const posts = [s.post(A), s.post(A)]
  to('https://bad.example/x')
  await s.after(30 * SEC)
  s.rule('site', 'bad.example', s.ann.id)
  s.edit(posts[0], `${A} edited`)
  s.post(`${B}`)
  to('https://bad.example/x')
  to('https://x.bad.example/')
  await s.after(30 * SEC)
  expect(s.jobs('send').map((j) => [j.url, j.state, j.told])).toEqual([[A, 'done', 1], [A, 'done', 1], [B, 'done', 0]])
  s.remove(posts[0])
  let allowed: boolean | undefined
  s.notify.mockImplementationOnce(async (_s, _t, mayPost) => { allowed = mayPost('https://bad.example/x', A); return 'sent' })
  expect(await s.after(30 * SEC)).toEqual([A])
  expect(allowed).toBe(true)
})

test('what was never told hears nothing of an edit without it, nor of the deletion', async () => {
  const s = await setup()
  const C = 'https://c.example/', D = 'https://d.example/'
  const id = s.post(`${A} ${B} ${C} ${D}`)
  s.rule('site', 'd.example')
  s.notify.mockResolvedValueOnce('none').mockResolvedValueOnce({ later: 'ECONNRESET' })
  expect(await s.after(30 * SEC)).toEqual([A, B, C])
  expect(s.jobs('send').map((j) => [j.url, j.told])).toEqual([[A, 0], [B, 0], [C, 1]])
  s.edit(id, 'nothing')
  expect(await s.after(30 * SEC)).toEqual([C])
  expect(s.jobs('send').map((j) => j.url)).toEqual([C])
  s.remove(id)
  expect(await s.after(HOUR)).toEqual([C])
})

test('a notice that has not left when its post is deleted never does', async () => {
  const s = await setup()
  const id = s.post(A)
  s.notify.mockResolvedValueOnce({ later: 'ECONNRESET' })
  await s.after(30 * SEC)
  s.clock.at += 15 * MIN - SEC
  s.remove(id)
  expect(await s.after(SEC)).toEqual([]) // due before the deletion is worked off
  expect(await s.after(HOUR)).toEqual([])
})

test('a page counts as told before the notice leaves, whatever comes back', async () => {
  const s = await setup()
  const id = s.post(A)
  const seen: unknown[] = []
  s.notify.mockImplementationOnce(async (_s, _t, mayPost) => {
    seen.push(s.jobs('send')[0].told, mayPost(A, A), s.jobs('send')[0].told)
    return { failed: 'HTTP 400' }
  })
  await s.after(30 * SEC)
  expect(seen).toEqual([0, true, 1])
  s.remove(id)
  expect(await s.after(30 * SEC)).toEqual([A])
})

test('an edit that drops a link stops a notice that has not left yet', async () => {
  const s = await setup()
  const id = s.post(A)
  s.clock.at += 30 * SEC
  await s.w.runDue()
  let go = () => {}
  let posted: boolean | undefined
  s.notify.mockImplementationOnce(async (_s, _t, mayPost) => {
    await new Promise<void>((done) => { go = done })
    posted = mayPost(A, A)
    return posted ? 'sent' : 'stopped'
  })
  const running = s.w.runDue()
  s.edit(id, B)
  s.clock.at += 30 * SEC
  await s.w.runDue()
  go()
  await running
  expect(posted).toBe(false)
  expect(s.told()).toEqual([A])
  expect(await s.after(0)).toEqual([B])
  expect(s.jobs('send')).toMatchObject([{ url: B, state: 'done' }])
})

// --- when to send ---

test('what fails for now is tried on the schedule, then failed with its reason', async () => {
  const s = await setup()
  s.post(A)
  s.notify.mockResolvedValue({ later: 'HTTP 500' })
  expect(await s.after(30 * SEC)).toEqual([A])
  for (const wait of [15 * MIN, HOUR, 4 * HOUR, 12 * HOUR, 24 * HOUR]) {
    expect(s.jobs('send')).toMatchObject([{ state: 'pending', error: 'HTTP 500' }])
    expect(await s.after(wait - 1)).toEqual([])
    expect(await s.after(1)).toEqual([A])
  }
  expect(s.jobs('send')).toMatchObject([{ state: 'failed', error: 'HTTP 500' }])
  expect(await s.after(99 * HOUR)).toEqual([])
  expect(s.wm.failures(5)).toMatchObject([{ target: A, error: 'HTTP 500' }])
})

test('what fails for good is not tried again; a page without an endpoint is done', async () => {
  const s = await setup()
  s.post(`${A} ${B}`)
  s.notify.mockResolvedValueOnce({ failed: 'HTTP 400' }).mockResolvedValueOnce('none')
  await s.after(30 * SEC)
  expect(s.jobs('send')).toMatchObject([{ state: 'failed', error: 'HTTP 400', attempts: 0 }, { state: 'done', error: null }])
  expect(await s.after(99 * HOUR)).toEqual([])
})

test.each([
  ['the 101st of a member', 101, (i: number) => `https://h${i}.example${i}/`],
  ['the 61st to one host, subdomains together', 61, (i: number) => `https://h${i}.a.example/`],
])('%s waits for the next hour, no attempt used, and holds nobody up', async (_n, n, url) => {
  const s = await setup()
  const bob = await s.person('bob')
  const mine = s.post('mine')
  const his = s.post('his', null, { author: bob })
  await s.after(30 * SEC)
  s.queueSend(n, url, mine)
  s.queueSend(1, () => B, n === 101 ? his : mine)
  if (n === 61) s.raw.prepare(`UPDATE webmention_jobs SET url = 'https://other.test/' WHERE url = ?`).run(B)
  const start = s.clock.at
  const told = await s.after(0)
  expect(told).toHaveLength(n) // all but one, and the other
  expect(told).not.toContain(url(n - 1))
  expect(told.at(-1)).toBe(n === 61 ? 'https://other.test/' : B)
  expect(s.jobs('send').filter((j) => j.state === 'pending')).toMatchObject([{ url: url(n - 1), attempts: 0, next: new Date(start + HOUR).toISOString() }])
  expect(await s.after(HOUR - 1)).toEqual([])
  expect(await s.after(1)).toEqual([url(n - 1)])
})

test('the 601st in an hour waits for the next', async () => {
  const s = await setup()
  const authors = [s.ann, ...await Promise.all([1, 2, 3, 4, 5, 6].map((i) => s.person(`p${i}`)))]
  const posts = authors.map((author) => s.post('x', null, { author }))
  await s.after(30 * SEC)
  posts.forEach((id, p) => s.queueSend(p < 6 ? 99 : 7, (i) => `https://x.h${p}x${i}.test${p}x${i}/`, id))
  expect(await s.after(0)).toHaveLength(600)
  expect(s.jobs('send').filter((j) => j.state === 'pending')).toMatchObject([{ attempts: 0 }])
  expect(await s.after(HOUR)).toHaveLength(1)
})

test('the endpoint\'s host has the same limit: the 61st waits, and its page has used its places', async () => {
  const s = await setup()
  const id = s.post('x')
  await s.after(30 * SEC)
  s.notify.mockImplementation(async (_s, target, mayPost) => (mayPost(target, target.includes('shared') ? 'https://a.wm.example/in' : target) ? 'sent' : 'stopped'))
  s.queueSend(61, (i) => `https://shared.h${i}.test${i}/`, id)
  const start = s.clock.at
  await s.after(0)
  expect(s.jobs('send').filter((j) => j.state === 'pending')).toMatchObject([{ attempts: 0, told: 0, next: new Date(start + HOUR).toISOString() }])
  s.queueSend(41, (i) => `https://h.b${i}.test${i}x/`, id)
  expect(await s.after(0)).toHaveLength(39) // 61 + 39 of the member's 100
})

// Pages of others that name this endpoint. wm.example has its 60 for the hour after this.
async function fullReceiver(s: S): Promise<string> {
  s.notify.mockImplementation(async (_s, target, mayPost) => (mayPost(target, 'https://wm.example/in') ? 'sent' : 'stopped'))
  const his = s.post('his', null, { author: await s.person('bob') })
  await s.after(30 * SEC)
  s.queueSend(60, (i) => `https://x${i}.wm.example/`, his)
  expect(await s.after(0)).toHaveLength(60)
  return his
}

test.each([
  ['60 of one host', 60, (i: number) => `https://h${i}.a.example/`],
  ['100 of one member', 100, (i: number) => `https://x.h${i}.test${i}/`],
])('while the endpoint\'s host is full, no more pages are fetched than any hour allows: %s', async (_n, most, url) => {
  const s = await setup()
  const id = s.post('mine')
  await fullReceiver(s)
  s.queueSend(300, url, id)
  expect(await s.after(0)).toHaveLength(most)
  expect(await s.after(HOUR - 1)).toEqual([])
  expect(s.jobs('send').filter((j) => j.postId === id).every((j) => j.state === 'pending' && j.attempts === 0 && !j.told)).toBe(true)
  expect(await s.after(1)).toHaveLength(most)
})

test('a page refused in a later hour frees no place in that hour', async () => {
  const s = await setup()
  const id = s.post('mine'), other = s.post('other', null, { author: await s.person('carol') })
  await s.after(30 * SEC)
  let go = () => {}
  s.notify.mockImplementationOnce(async (_s, target, mayPost) => {
    await new Promise<void>((done) => { go = done })
    return mayPost(target, 'https://wm.example/in') ? 'sent' : 'stopped'
  })
  s.queueSend(1, () => 'https://slow.a.example/', id)
  const running = s.w.runDue()
  s.clock.at += HOUR
  await fullReceiver(s)
  s.notify.mockImplementation(async (_s, target, mayPost) => (mayPost(target, target) ? 'sent' : 'stopped'))
  s.queueSend(60, (i) => `https://h${i}.a.example/`, other)
  expect((await s.after(0)).filter((t) => t.includes('a.example'))).toHaveLength(60)
  go()
  await running
  expect(s.jobs('send').find((j) => j.url === 'https://slow.a.example/')).toMatchObject({ state: 'pending', attempts: 0 })
  s.queueSend(1, () => 'https://late.a.example/', other)
  expect(await s.after(0)).toEqual([])
})

test.each<[string, (s: S, id: string) => void, boolean, boolean]>([
  ['deleted', (s, id) => s.remove(id), false, false],
  ['deleted, to a page that was told', (s, id) => s.remove(id), true, true],
  ['no longer visible', (s) => { s.raw.prepare(`UPDATE users SET approved_at = NULL`).run() }, false, false],
  ['blocked, the page in the post', (s) => s.rule('site', 'a.example'), false, false],
  ['blocked, the page it led to', (s) => s.rule('site', 'final.example', s.ann.id), true, false],
])('what happens during the fetch counts: %s', async (_n, happen, toldBefore, allowed) => {
  const s = await setup()
  const id = s.post(A)
  if (toldBefore) {
    await s.after(30 * SEC)
    s.edit(id, `${A} edited`)
  }
  let answer: boolean | undefined
  s.notify.mockImplementationOnce(async (_s, _t, mayPost) => {
    happen(s, id)
    answer = mayPost('https://final.example/', 'https://final.example/wm')
    return answer ? 'sent' : 'stopped'
  })
  await s.after(30 * SEC)
  expect(answer).toBe(allowed)
  expect(s.jobs('send')).toMatchObject([{ state: 'done', told: toldBefore ? 1 : 0 }])
})

test('many changed posts in a row let other work in between', async () => {
  const s = await setup()
  for (let i = 0; i < 50; i++) s.post('x')
  s.clock.at += 30 * SEC
  s.w.start()
  await new Promise((done) => setImmediate(done))
  expect(s.jobs('expand').length).toBeGreaterThan(0)
  await s.w.stop()
})

test('a refused place in one limit is given back in the others', async () => {
  const s = await setup()
  const id = s.post('x')
  await s.after(30 * SEC)
  s.queueSend(100, (i) => `https://h${i}.a.example/`, id)
  expect(await s.after(0)).toHaveLength(60)
  s.queueSend(41, (i) => `https://h.b${i}.test${i}/`, id)
  expect(await s.after(0)).toHaveLength(40)
})

test('a member who takes no webmentions still sends them', async () => {
  const s = await setup()
  s.wm.setMode(s.ann.id, 'off')
  s.post(A)
  expect(await s.after(30 * SEC)).toEqual([A])
})

test('while the site is off nothing is sent but pages are read; what is due goes out when it is on', async () => {
  const s = await setup()
  const id = s.post(A)
  await s.repo.setSetting('webmentions', 'off')
  s.wm.queueRead({ postId: id, source: B, now: s.now() })
  expect(await s.after(HOUR)).toEqual([])
  expect(s.fetchPage).toHaveBeenCalledWith(B)
  await s.repo.setSetting('webmentions', 'on')
  expect(await s.after(0)).toEqual([A])
})

test('slow notices leave room for reading, and a queue of pages leaves room for notices', async () => {
  const s = await setup()
  const id = s.post('x')
  await s.after(30 * SEC)
  s.notify.mockImplementation(() => new Promise(() => {}))
  s.fetchPage.mockImplementation(() => new Promise(() => {}))
  s.queueSend(9, (i) => `https://h${i}.test${i}/`, id)
  void s.w.runDue()
  expect(s.notify).toHaveBeenCalledTimes(2)
  for (let i = 0; i < 9; i++) s.wm.queueRead({ postId: id, source: `https://r${i}.test${i}/`, now: s.now() })
  void s.w.runDue()
  void s.w.runDue()
  expect([s.notify.mock.calls.length, s.fetchPage.mock.calls.length]).toEqual([2, 2])
})

test('looking for due jobs does not go through the postponed ones, nor through another kind', async () => {
  const s = await setup()
  const real = s.raw.prepare.bind(s.raw)
  const seen: string[] = []
  vi.spyOn(s.raw, 'prepare').mockImplementation((sql: string) => { seen.push(sql); return real(sql) })
  s.wm.dueJobs(T, 4, new Set(), ['read'])
  const plan = real(`EXPLAIN QUERY PLAN ${seen[0]}`).all('read', T, '[]', 4) as { detail: string }[]
  expect(plan[0].detail).toContain('USING INDEX webmention_jobs_due_idx (state=? AND kind=? AND next_attempt_at<?)')
  expect(plan.map((p) => p.detail).join()).not.toContain('TEMP B-TREE')
})

// --- the sender ---

const SRC = `${PUB}/post/1?a=b&c`
const html = (body: string, headers: Record<string, string> = {}, status = 200) => new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8', ...headers } })
const WM = { link: '</wm>; rel="webmention"' }

function sender(routes: Record<string, () => Response | Promise<Response>>, over: Partial<Parameters<typeof createSender>[0]> = {}) {
  const answers: Response[] = []
  const fetchFn = vi.fn(async (url: string | URL | Request, _init?: RequestInit) => {
    const route = routes[String(url)]
    if (!route) throw new Error(`unexpected ${String(url)}`)
    const res = await route()
    answers.push(res)
    return res
  })
  const lookupFn = async (host: string) => {
    if (host === 'nowhere.test') throw new Error('ENOTFOUND')
    return [{ address: host === 'inside.test' ? '10.0.0.5' : '93.184.216.34' }]
  }
  const real = createSender({ fetchFn: fetchFn as unknown as typeof fetch, lookupFn, readPageEndpoint, ...over })
  const send = (source: string, target: string, mayPost: Parameters<Send>[2] = () => true) => real(source, target, mayPost)
  const posted = () => fetchFn.mock.calls.filter(([, init]) => init?.method === 'POST').map(([url, init]) => ({ url: String(url), init: init! }))
  return { send, fetchFn, posted, answers, asked: () => fetchFn.mock.calls.map(([url]) => String(url)) }
}

test.each([
  [null, null],
  ['', null],
  ['<https://a.example/wm>; rel="webmention"', 'https://a.example/wm'],
  ['</wm?x=1&y=2>; rel=webmention', 'https://a.example/wm?x=1&y=2'],
  ['<wm>;rel=WebMention', 'https://a.example/dir/wm'],
  ['<>; rel=webmention', 'https://a.example/dir/page?q=1'],
  ['</f>; rel="feed", </a,b>; title="x, y"; REL = "nofollow webmention"', 'https://a.example/a,b'],
  ['</one>; rel=webmention, </two>; rel=webmention', 'https://a.example/one'],
  ['</f>; rel=feed; rel=webmention', null], // only the first rel counts
  ['</f>; title="; rel=webmention"; rel=feed', null],
  ['</f?rel=webmention>; rel=feed', null],
  ['</f>; rel="webmentions"', null],
  ['</f; rel=webmention', null],
  ['<javascript:alert(1)>; rel=webmention', null],
  ['<https://u:p@a.example/wm>; rel=webmention', null],
])('the endpoint in the Link header %s', (header, endpoint) => {
  expect(endpointFromLink(header, 'https://a.example/dir/page?q=1')).toBe(endpoint)
})

test('a hostile Link header is read in no time', () => {
  const started = performance.now()
  for (const piece of ['<', '<a>;', ';rel="', '<a>; rel=', ' ', '; ', ';a', '"', ';rel ', '<a>;rel="x']) endpointFromLink(`<a>${piece.repeat(200_000)}`, A)
  expect(performance.now() - started).toBeLessThan(1500)
})

test.each([
  ['the header', () => html('<link rel="webmention" href="/body">', WM), 'https://a.example/wm'],
  ['the header of a PDF', () => new Response('%PDF', { headers: { 'content-type': 'application/pdf', ...WM } }), 'https://a.example/wm'],
  ['<link>', () => html('<a href="/x">x</a><link rel="webmention" href="wm?k=v&amp;z=1">'), 'https://a.example/wm?k=v&z=1'],
  ['<a>', () => html('<a rel="webmention" href="https://b.example/wm">x</a>'), 'https://b.example/wm'],
])('an endpoint in %s gets exactly source and target', async (_n, page, endpoint) => {
  const t = sender({ [A]: page, [endpoint]: () => new Response('thanks', { status: 202 }) })
  expect(await t.send(SRC, A)).toBe('sent')
  expect(t.asked()).toEqual([A, endpoint])
  const [{ init }] = t.posted()
  expect(init.body).toBe('source=https%3A%2F%2Frsc.test%2Fpost%2F1%3Fa%3Db%26c&target=https%3A%2F%2Fa.example%2Fone')
  expect(new Headers(init.headers).get('content-type')).toBe('application/x-www-form-urlencoded')
  expect(init.redirect).toBe('manual')
  expect(t.answers[1].bodyUsed).toBe(false)
  for (const [, i] of t.fetchFn.mock.calls) expect(i?.signal?.aborted).toBe(true) // no connection is kept
})

test('the check before the POST gets the final page and the endpoint; refused, nothing is sent', async () => {
  const routes = { [A]: () => new Response(null, { status: 302, headers: { location: B } }), [B]: () => html('', { link: '<https://c.example/wm>; rel=webmention' }), 'https://c.example/wm': () => new Response() }
  const t = sender(routes)
  const mayPost = vi.fn(() => { expect(t.asked()).toEqual([A, B]); return false })
  expect(await t.send(SRC, A, mayPost)).toBe('stopped')
  expect(mayPost.mock.calls).toEqual([[B, 'https://c.example/wm']])
  expect(t.asked()).toEqual([A, B])
  const inBody = sender({ [A]: () => html('<a rel="webmention" href="/wm">x</a>') })
  expect(await inBody.send(SRC, A, (page, endpoint) => { expect([page, endpoint]).toEqual([A, 'https://a.example/wm']); return false })).toBe('stopped')
})

test('a lookup that ends after the deadline asks and sends nothing more', async () => {
  let answer = (_: { address: string }[]) => {}
  const lookupFn = (host: string) => (host === 'slow.test' ? new Promise<{ address: string }[]>((done) => { answer = done }) : Promise.resolve([{ address: '93.184.216.34' }]))
  const t = sender({ [A]: () => html('', { link: '<https://slow.test/wm>; rel=webmention' }) }, { lookupFn, deadlineMs: 5 })
  const mayPost = vi.fn(() => true)
  expect(await t.send(SRC, A, mayPost)).toEqual({ later: 'no answer in time' })
  answer([{ address: '93.184.216.34' }])
  await new Promise((done) => setImmediate(done))
  expect(mayPost).not.toHaveBeenCalled()
  expect(t.asked()).toEqual([A])
})

test('after a redirect the endpoint is relative to the last page, the target stays the first', async () => {
  const t = sender({ [A]: () => new Response(null, { status: 302, headers: { location: 'https://b.example/dir/x' } }), 'https://b.example/dir/x': () => html('', { link: '<wm>; rel=webmention' }), 'https://b.example/dir/wm': () => new Response() })
  expect(await t.send(SRC, A)).toBe('sent')
  expect(t.posted()[0].init.body).toContain('target=https%3A%2F%2Fa.example%2Fone')
})

test.each([
  ['a page without one', () => html('hello')],
  ['a picture', () => new Response('x', { headers: { 'content-type': 'image/png' } })],
  ['an endpoint on this site', () => html('', { link: `<${PUB}/webmention>; rel=webmention` })],
])('nothing to tell: %s', async (_n, page) => {
  const t = sender({ [A]: page })
  expect(await t.send(SRC, A)).toBe('none')
  expect(t.asked()).toEqual([A])
})

test('a private address is never asked: target, endpoint or either behind a redirect', async () => {
  const inside = 'http://inside.test/x'
  const failed = { failed: expect.any(String) }
  const none = sender({})
  for (const url of [inside, 'http://127.0.0.1/', 'http://localhost/', 'http://[::1]/']) expect(await none.send(SRC, url)).toBe('none')
  expect(none.fetchFn).not.toHaveBeenCalled()

  const moved = sender({ [A]: () => new Response(null, { status: 302, headers: { location: inside } }) })
  expect(await moved.send(SRC, A)).toBe('none')
  expect(moved.asked()).toEqual([A])
  for (const page of [html('', { link: `<${inside}>; rel=webmention` }), html(`<a rel="webmention" href="${inside}">x</a>`)]) {
    const t = sender({ [A]: () => page })
    expect(await t.send(SRC, A)).toEqual(failed)
    expect(t.asked()).toEqual([A])
  }
  const redirected = sender({ [A]: () => html('', WM), 'https://a.example/wm': () => new Response(null, { status: 307, headers: { location: inside } }) })
  expect(await redirected.send(SRC, A)).toEqual({ later: expect.any(String) })
  expect(redirected.asked()).toEqual([A, 'https://a.example/wm'])
})

test.each<[string, Parameters<typeof sender>[0], unknown]>([
  ['a target that is gone', { [A]: () => html('x', {}, 410) }, 'none'],
  ['a target that fails', { [A]: () => html('x', {}, 503) }, { later: 'the page answered with error 503' }],
  ['a target too busy', { [A]: () => html('x', {}, 429) }, { later: 'the page answered with error 429' }],
  ['a target that cannot be reached', { [A]: () => { throw new Error('ECONNRESET') } }, { later: 'ECONNRESET' }],
  ['a target too large', { [A]: () => html('x'.repeat(2 * 1024 * 1024 + 1)) }, 'none'],
  ['an endpoint that does not exist', { [A]: () => html('', { link: '<https://nowhere.test/>; rel=webmention' }) }, { later: 'blocked callback host does not resolve' }],
  ...([[400, 'failed'], [404, 'failed'], [429, 'later'], [500, 'later'], [302, 'later']] as const).map(([status, kind]): [string, Parameters<typeof sender>[0], unknown] => [
    `an endpoint that says ${status}`, { [A]: () => html('', WM), 'https://a.example/wm': () => new Response(null, { status }) }, { [kind]: `the endpoint answered with error ${status}` },
  ]),
  ['an endpoint that cannot be reached', { [A]: () => html('', WM), 'https://a.example/wm': () => { throw new Error('ECONNRESET') } }, { later: 'ECONNRESET' }],
])('%s', async (_n, routes, result) => {
  const t = sender(routes)
  expect(await t.send(SRC, A)).toEqual(result)
  for (const [, i] of t.fetchFn.mock.calls) expect(i?.signal?.aborted).toBe(true)
})

test('a host that does not exist is tried again', async () => {
  expect(await sender({}).send(SRC, 'https://nowhere.test/')).toEqual({ later: 'blocked callback host does not resolve' })
})

test.each([['the page', A, {}], ['the endpoint', 'https://a.example/wm', { [A]: () => html('', WM) }]])('%s too slow: tried again, and the request ended', async (_n, slow, routes) => {
  const t = sender({ ...routes, [slow]: () => new Promise<Response>(() => {}) }, { deadlineMs: 5 })
  expect(await t.send(SRC, A)).toEqual({ later: 'no answer in time' })
  expect(t.fetchFn.mock.calls.at(-1)![1]?.signal?.aborted).toBe(true)
})

test.each([
  ['stalls the parser', new Error('web page took too long to read'), 'none'],
  ['uses up its memory', Object.assign(new Error('Worker terminated'), { code: 'ERR_WORKER_OUT_OF_MEMORY' }), 'none'],
  ['cannot be read for another reason', new Error('web page could not be read'), { later: 'web page could not be read' }],
])('a page that %s', async (_n, err, result) => {
  const t = sender({ [A]: () => html('x') }, { readPageEndpoint: async () => { throw err } })
  expect(await t.send(SRC, A)).toEqual(result)
})
