// Making events (docs/superpowers/plans/2026-12-31-events-making.md).
import { expect, test } from 'vitest'
import { eventInput } from '../src/domain/event.ts'
import { readPageResponse } from '../src/domain/read-page.ts'
import { createAcquisition } from '../src/logical/acquisition.ts'
import { eventHtml, eventInText, eventMarkdown } from '../src/logical/event-text.ts'
import type { Goer } from '../src/logical/going.ts'
import { drainReconciliationAsync } from '../src/logical/reconcile.ts'
import { createVerificationRunner } from '../src/logical/verification.ts'
import type { ReadResponse } from '../src/webmentions/store.ts'
import { makeTestApp, PUB } from './approval-helper.ts'

const WALK = { start: '2099-01-23T10:00+01:00', end: '2099-01-23T12:30+01:00', place: 'The old steps, North Quay' }

async function setup(publicUrl = PUB) {
  const t = await makeTestApp({ publicUrl })
  const now = () => new Date().toISOString(), lookupFn = async () => [{ address: '93.184.216.34' }]
  const member = async (name: string, approved = true) => {
    const cookie = await t.register(`${name}@x.test`), { user } = await t.me(cookie)
    if (approved) t.repo.people.stampApproved(user.id, now())
    t.repo.raw.prepare('UPDATE users SET display_name = ? WHERE id = ?').run(name, user.id)
    const go = async (method: string, path: string, body?: unknown) => { const res = await t.send(method, path, cookie, body); return { status: res.status, body: await res.json() as any } }
    return {
      ...user, go, answer: async (post: string, answer: string) => (await go('POST', '/acts', { does: 'rsvp', answer, post })).body.id as string,
      event: async (more: object = {}) => (await go('POST', '/posts', { title: 'Low-tide walk', content: 'Bring boots.', event: WALK, ...more })).body.post.id as string,
      news: async () => (await go('GET', '/me/for-you')).body.entries.map((e: any) => [e.why, e.item?.id ?? e.response?.id]),
      lines: async () => (await go('GET', '/me/for-you')).body.entries.map((e: any) => e.acts && `${e.acts.does} ${e.acts.newest} ${e.acts.count}`),
    }
  }
  const item = (id: string) => t.store.snapshot((tx) => tx.projectItem(id, { localAccountId: null }))!
  const goes = async (id: string) => ((await (await t.app.request(`/post/${id}/thread`)).json()) as { goes?: Goer[] }).goes
  const names = async (id: string) => (await goes(id))!.map((g) => `${g.name} ${g.answer}`)
  const read = async (url: string, body: string) => {
    const fetchFn = (async () => new Response(body)) as unknown as typeof fetch
    t.repo.raw.prepare(`INSERT OR IGNORE INTO remote_sources_v2 (id, canonical_url, attribution_mode, operation, governance, provenance, created_at) VALUES (?, ?, 'single_publisher', 'enabled', 'allowed', 'admin_federation', ?)`).run(url, url, now())
    await createAcquisition({ db: t.db, lookupFn, fetchFn }).acquireSource(url, { kind: 'scheduled' }, undefined)
    const { runVerificationBatch } = createVerificationRunner({ db: t.db, store: t.store, lookupFn, fetchFn })
    await drainReconciliationAsync({ store: t.store, now, runVerificationBatch: ({ claim, now }) => runVerificationBatch(claim, now) })
  }
  const lens = () => t.store.snapshot((tx) => tx.projectTimeline({ lens: { kind: 'public' }, before: null, limit: 50, viewer: { localAccountId: null } })).timeline
  // An answer on another site, read as the worker reads it.
  const mention = (postId: string, page: string, answer: ReadResponse['answer'], more: Partial<ReadResponse> = {}) => t.webmentions.apply({ postId, source: page, now: more.publishedAt ?? now(), read: {
    kind: 'reply', page, site: new URL(page).host, authorName: 'Rosa', authorUrl: `${new URL(page).origin}/`, content: '', publishedAt: now(), answer, wordless: true, ...more,
  } })
  // The member says yes to all that waits.
  const letIn = (me: { id: string }) => {
    for (const w of t.webmentions.list(me.id, { state: 'waiting', limit: 50 }).items) t.webmentions.act(me.id, me.id, { id: w.id, action: 'approve', changedAt: w.changedAt, now: now() })
  }
  return { ...t, letIn, member, item, goes, names, read, lens, mention, xml: async (handle: string) => (await t.app.request(`/users/${handle}/feed.xml`)).text() }
}

test('what somebody says of an event: nothing is left out silently', () => {
  expect(eventInput(WALK)).toEqual(WALK)
  expect(eventInput({ start: '2099-01-23', end: '', place: '' })).toEqual({ start: '2099-01-23', end: null, place: null })
  expect(eventInput({ start: '2099-01-23T22:00', end: '2099-01-23' })).toMatchObject({ end: '2099-01-23' })
  expect(['', undefined, '2099-02-31'].map((start) => eventInput({ start }))).toEqual(['start', 'start', 'start'])
  expect(eventInput({ start: '2099-01-23', end: '2099-01-22' })).toBe('end')
  expect(eventInput({ start: '2099-01-23', end: 'late' })).toBe('end')
  expect(eventInput({ start: '2099-01-23', place: 'https://meet.example/x' })).toBe('place')
  expect(eventInput(null)).toBe('start')
})

test('an event needs a name and a start, and an approved member', async () => {
  const s = await setup(), ann = await s.member('ann'), eve = await s.member('eve', false)
  const id = await ann.event()
  expect(s.item(id)).toMatchObject({ postKind: 'event', title: 'Low-tide walk', content: 'Bring boots.', event: WALK, updatedAt: null })
  const bare = await ann.event({ content: '', event: { start: '2099-01-23' } })
  expect(s.item(bare)).toMatchObject({ postKind: 'event', content: '', event: { start: '2099-01-23', end: null, place: null } })
  const status = async (who: typeof ann, more: object) => (await who.go('POST', '/posts', { title: 'Walk', content: '', event: WALK, ...more })).status
  expect(await status(ann, { title: undefined })).toBe(400)
  expect((await ann.go('POST', '/posts', { title: 'Walk', event: {} })).body).toMatchObject({ code: 'start' })
  expect(await status(ann, { inReplyTo: id })).toBe(400)
  expect(await status(eve, {})).toBe(403)
  expect(s.repo.raw.prepare('SELECT count(*) FROM held_posts').pluck().get()).toBe(0)
})

test('who goes: each once with the latest answer, from here and from other sites', async () => {
  const s = await setup(), ann = await s.member('ann'), bob = await s.member('bob'), id = await ann.event()
  expect(await s.goes(id)).toEqual([])
  await ann.answer(id, 'yes')
  await bob.answer(id, 'maybe')
  s.mention(id, 'https://rosa.example/1', 'yes', { publishedAt: '2026-01-01T00:00:00.000Z' })
  s.mention(id, 'https://rosa.example/2', 'interested', { publishedAt: '2026-01-02T00:00:00.000Z' })
  expect(await s.names(id)).toEqual(['ann yes', 'bob maybe']) // it waits
  s.letIn(ann)
  expect(await s.names(id)).toEqual(['Rosa interested', 'ann yes', 'bob maybe'])
  await bob.answer(id, 'no')
  expect(await s.names(id)).toEqual(['Rosa interested', 'ann yes', 'bob no'])
  expect((await s.goes(id))!.map((g) => [g.url, g.site])).toEqual([['https://rosa.example/2', 'rosa.example'], [`/u/${ann.handle}`, null], [`/u/${bob.handle}`, null]])
  // A page that says bob wrote it, on a site that is not bob's, answers for nobody else.
  s.mention(id, 'https://liar.example/1', 'yes', { authorName: 'bob', authorUrl: `${PUB}/u/${bob.handle}` })
  s.letIn(ann)
  expect(await s.names(id)).toContain('bob no')
  // Bob's own site, proven.
  s.repo.raw.prepare(`INSERT INTO profile_links (user_id, position, url, verified_at) VALUES (?, 0, 'https://bob.example/', '2026-01-01')`).run(bob.id)
  s.mention(id, 'https://bob.example/going', 'yes', { authorName: 'Bob there' })
  s.letIn(ann)
  expect((await s.names(id)).filter((n) => /bob/i.test(n))).toEqual(['bob yes', 'Bob there yes']) // the liar's and Bob's
  expect(s.item(id).directReplyCount).toBe(0)
})

test('who goes, told to one of them: without their own answers, and without what is an entry already', async () => {
  const s = await setup(), ann = await s.member('ann'), bob = await s.member('bob'), cleo = await s.member('cleo'), id = await ann.event()
  const told = (who: { id: string }) => s.store.goersOf(id, s.store.leaving(who.id)).map((g) => `${g.name} ${g.answer}`)
  s.repo.raw.prepare(`INSERT INTO profile_links (user_id, position, url, verified_at) VALUES (?, 0, 'https://ann.example/', '2026-01-01')`).run(ann.id)
  await ann.answer(id, 'yes')
  await bob.answer(id, 'maybe')
  s.mention(id, 'https://ann.example/going', 'yes', { authorName: 'Ann there' })
  s.mention(id, 'https://rosa.example/1', 'yes')
  s.mention(id, 'https://tom.example/1', 'yes', { authorName: 'Tom', wordless: false, content: '<p>With my dog.</p>' }) // a reply
  s.letIn(ann)
  const html = (words = '') => `<p><data class="p-rsvp" value="yes">Going</data> to <a class="u-in-reply-to" href="${PUB}/post/${id}">x</a></p>${words}`
  const feed = (site: string, words?: string) => s.read(`https://${site}/feed`, `<rss version="2.0"><channel><title>${site}</title><item><guid>https://${site}/1</guid><link>https://${site}/1</link><description><![CDATA[${html(words)}]]></description></item></channel></rss>`)
  await feed('ann.example')
  await feed('words.example', '<p>I bring cake.</p>')
  s.mention(id, 'https://words.example/1', 'yes', { authorName: 'Words again' })
  s.letIn(ann)
  await cleo.go('POST', '/posts', { content: 'Sharing a car?', act: { does: 'rsvp', answer: 'yes', post: id } })
  expect(told(ann)).toEqual(['bob maybe', 'Rosa yes'])
  expect(told(bob)).toEqual(expect.arrayContaining(['ann yes', 'Rosa yes']))
  expect(told(bob)).not.toContain('bob maybe')
  expect((await s.names(id)).length).toBe(7)
})

test('an answer from elsewhere waits as a reply does; its words stay a reply', async () => {
  const s = await setup(), ann = await s.member('ann'), id = await ann.event()
  s.webmentions.setMode(ann.id, 'hold')
  s.mention(id, 'https://rosa.example/1', 'yes')
  expect(await s.goes(id)).toEqual([])
  const [waiting] = s.webmentions.list(ann.id, { state: 'waiting', limit: 10 }).items
  expect(waiting).toMatchObject({ kind: 'reply', answer: 'yes', content: '' })
  s.webmentions.act(ann.id, ann.id, { id: waiting.id, action: 'approve', changedAt: waiting.changedAt, now: new Date().toISOString() })
  expect(await s.names(id)).toEqual(['Rosa yes'])
  expect(s.webmentions.forThread([id]).replies).toEqual([])
  expect(await ann.lines()).toEqual(['rsvp Rosa 1']) // news, but no reply
  s.webmentions.setMode(ann.id, 'accept')
  s.mention(id, 'https://rosa.example/1', 'no', { wordless: false, content: '<p>My knee!</p>' })
  expect(await s.names(id)).toEqual(['Rosa no'])
  expect(s.webmentions.forThread([id]).replies).toMatchObject([{ content: '<p>My knee!</p>', answer: 'no' }])
  // The page is changed again, and says "Going" in words only.
  s.mention(id, 'https://rosa.example/1', 'yes', { wordless: false, content: `RSVP yes to ${PUB}/post/${id}` })
  expect(s.webmentions.forThread([id]).replies).toEqual([])
  for (const content of ['Unfortunately no', 'Yes https://list.example/what-i-bring']) {
    s.mention(id, 'https://rosa.example/1', 'yes', { wordless: false, content })
    expect(s.webmentions.forThread([id]).replies).toMatchObject([{ content }])
  }
  // Below a post that is no event it is a reply, as it was.
  const note = (await ann.go('POST', '/posts', { content: 'Hello' })).body.post.id
  s.mention(note, 'https://rosa.example/9', 'yes', { content: 'Yes to all' })
  expect(s.webmentions.forThread([note]).replies).toMatchObject([{ content: 'Yes to all' }])
  expect(s.webmentions.forThread([note]).replies[0]).not.toHaveProperty('answer')
})

test('a page that answers is read with its answer', async () => {
  const page = (inner: string) => readPageResponse(`<div class="h-entry"><a class="u-in-reply-to" href="${PUB}/post/1">e</a> ${inner}</div>`, 'https://rosa.example/1', `${PUB}/post/1`)
  expect(await page('<span class="p-rsvp">Yes</span>')).toMatchObject({ kind: 'reply', answer: 'yes', wordless: true })
  expect(await page('<data class="p-rsvp" value="no">x</data><div class="e-content">My knee!</div>')).toMatchObject({ answer: 'no', wordless: false, content: 'My knee!' })
  expect(await page('<span class="p-rsvp">remote</span>')).not.toHaveProperty('answer')
})

test('another date: who answered sees it, and the sites of the others are told', async () => {
  const s = await setup(), ann = await s.member('ann'), bob = await s.member('bob'), eve = await s.member('eve'), id = await ann.event()
  await bob.answer(id, 'yes')
  s.mention(id, 'https://rosa.example/1', 'yes')
  s.letIn(ann)
  expect(s.webmentions.answersTo(id)).toEqual([])
  const edit = (event: object, content = 'Bring boots.') => ann.go('PATCH', `/posts/${id}`, { content, title: 'Low-tide walk', event })
  await edit(WALK, 'Bring big boots.') // another text is no other date
  expect(await bob.news()).toEqual([])
  s.repo.raw.prepare('DELETE FROM webmention_jobs').run()
  expect((await edit({ ...WALK, start: '2099-01-24T10:00+01:00', end: null }, 'Bring big boots.')).status).toBe(200)
  expect(s.item(id)).toMatchObject({ event: { start: '2099-01-24T10:00+01:00', end: null }, updatedAt: expect.any(String) })
  expect(await bob.news()).toEqual([['event', id]])
  await eve.answer(id, 'yes') // having seen the new date
  expect([await ann.lines(), await eve.news()]).toEqual([['rsvp eve 3'], []])
  expect(s.webmentions.answersTo(id)).toEqual(['https://rosa.example/1'])
  expect(s.repo.raw.prepare(`SELECT count(*) FROM webmention_jobs WHERE kind = 'expand' AND post_id = ?`).pluck().get(id)).toBe(1)
  expect((await edit({ start: 'soon' })).body).toMatchObject({ code: 'start' })
  expect((await ann.go('PATCH', `/posts/${id}`, { content: '', title: 'Walk' })).status).toBe(200) // no words needed
  expect(s.item(id)).toMatchObject({ title: 'Walk', content: '', event: { start: '2099-01-24T10:00+01:00' } })
})

test('cancelled: the page stays; for good; only by who made it', async () => {
  const s = await setup(), ann = await s.member('ann'), bob = await s.member('bob'), id = await ann.event()
  await bob.answer(id, 'yes')
  expect((await bob.go('POST', `/posts/${id}/cancel`)).status).toBe(403)
  expect((await ann.go('POST', '/posts/nothing/cancel')).status).toBe(404)
  expect((await ann.go('POST', `/posts/${id}/cancel`)).status).toBe(200)
  expect(s.item(id)).toMatchObject({ postKind: 'event', content: 'Bring boots.', event: { ...WALK, cancelled: true } })
  expect(await bob.news()).toEqual([['event', id]])
  expect((await ann.go('POST', '/acts', { does: 'rsvp', answer: 'yes', post: id })).body).toEqual({ error: 'This event is cancelled.' })
  expect(await s.names(id)).toEqual(['bob yes'])
  await ann.go('PATCH', `/posts/${id}`, { content: 'Sorry.', title: 'Low-tide walk', event: WALK })
  expect(s.item(id)).toMatchObject({ content: 'Sorry.', event: { cancelled: true } })
  const note = (await ann.go('POST', '/posts', { content: 'Hello' })).body.post.id
  await ann.go('POST', `/posts/${note}/cancel`)
  await ann.go('PATCH', `/posts/${note}`, { content: 'Hello!', event: WALK })
  expect(s.item(note)).toMatchObject({ content: 'Hello!', event: null, postKind: 'note' })
  // Deleting is as for any post.
  await ann.go('DELETE', `/posts/${id}`)
  expect([await bob.news(), s.repo.raw.prepare('SELECT count(*) FROM post_events').pluck().get()]).toEqual([[], 0])
})

test('another RSC site reads the event from the feed, its changes, and answers it', async () => {
  const here = await setup(), there = await setup('https://other.test')
  const ann = await here.member('ann'), jo = await there.member('jo'), id = await ann.event()
  const pull = async () => there.read(`${PUB}/users/${ann.handle}/feed.xml`, await here.xml(ann.handle))
  await pull()
  const [event] = there.lens()
  expect(event).toMatchObject({ postKind: 'event', title: 'Low-tide walk', event: WALK, contentMarkdown: null })
  expect(event.content!.trim()).toBe('<p>Bring boots.</p>')
  await pull()
  expect(there.item(event.id).updatedAt).toBeNull()
  const answer = await jo.answer(event.id, 'yes')
  expect(there.item(answer)).toMatchObject({ act: { answer: 'yes', url: `${PUB}/post/${id}`, item: { title: 'Low-tide walk', text: 'Bring boots.', event: WALK } } })
  expect(await there.names(event.id)).toEqual(['jo yes'])
  // The answer comes back by feed: a face among those who go, no reply.
  await here.read(`https://other.test/users/${jo.handle}/feed.xml`, await there.xml(jo.handle))
  expect((await here.goes(id))!).toMatchObject([{ answer: 'yes', site: 'other.test', url: `https://other.test/post/${answer}`, member: null }])
  // The same answer by webmention is the same answer.
  here.mention(id, `https://other.test/post/${answer}`, 'yes', { authorName: 'jo', authorUrl: `https://other.test/u/${jo.handle}` })
  here.letIn(ann)
  expect(await here.goes(id)).toHaveLength(1)
  await ann.go('POST', `/posts/${id}/cancel`)
  await pull()
  expect(there.item(event.id)).toMatchObject({ event: { ...WALK, cancelled: true }, updatedAt: expect.any(String) })
  expect(there.item(event.id).content!.trim()).toBe('<p>Bring boots.</p>')
})

test('the marks in a feed: ours, and those of others', () => {
  const html = eventHtml({ ...WALK, end: '2099-01-24T12:30+01:00', place: 'Fish & "Chips" <b>' }, 'A "walk"')
  expect(html).toContain('Friday 23 January 2099, 10:00</time> to <time class="dt-end" datetime="2099-01-24T12:30+01:00">Saturday 24 January 2099, 12:30</time> (UTC+01:00)')
  expect(eventInText(`${html}<p>Words</p>`)).toEqual({ event: { ...WALK, end: '2099-01-24T12:30+01:00', place: 'Fish & "Chips" <b>' }, content: '<p>Words</p>' })
  for (const event of [{ start: '2099-01-23', end: null, place: null }, { start: '2099-01-23', end: '2099-01-25', place: null }, { start: '2099-03-28T22:00+01:00', end: '2099-03-29T04:00+02:00', place: 'x', cancelled: true as const }, { start: '2099-01-23T10:00Z', end: null, place: 'to' }]) {
    expect(eventInText(eventHtml(event, 'to'))).toEqual({ event, content: '' })
  }
  expect(eventMarkdown({ ...WALK, place: 'a_b' })).toBe('Friday 23 January 2099, 10:00 to 12:30 (UTC+01:00)  \na\\_b')
  const other = (inner: string) => `<p>Hello</p><div class="h-event"><h2 class="p-name">Gig</h2><time class="dt-start" datetime="2099-01-23 20:00">tonight</time>${inner}</div>`
  // Between the marks of others there can be more than the card shows, so all of it stays.
  const bar = other(' at <span class="p-location"><a href="https://meet.example/1">Bar</a></span>')
  expect(eventInText(bar)).toEqual({ event: { start: '2099-01-23T20:00', end: null, place: 'Bar' }, content: bar })
  const words = other('<p class="p-summary">Loud.</p>'), link = other('<a href="https://tickets.example">,</a>')
  expect([eventInText(words)!.content, eventInText(link)!.content]).toEqual([words, link])
  expect(eventInText(other('<div class="p-location h-adr"><span class="p-street-address">1 Main St</span> <span class="p-locality">Ghent</span></div>'))!.event.place).toBe('Ghent')
  expect(eventInText(other('') + other(''))).toBeNull() // a list
  expect(eventInText(`<blockquote class="h-cite">${other('')}</blockquote>`)).toBeNull()
  expect(eventInText('<div class="h-event">No date</div>')).toBeNull()
  // A pattern with two ways to read the same sign would take for ever here.
  const start = performance.now()
  eventInText(other(`utc${'----utc'.repeat(2000)}x`))
  expect(performance.now() - start).toBeLessThan(500)
  // Never closed, and nested without end.
  expect(eventInText('<div class="h-event">'.repeat(5000))).toBeNull()
})

test('a blog that RSC reads answers twice: one person, with the latest answer, also when it sends a webmention', async () => {
  const s = await setup(), ann = await s.member('ann'), id = await ann.event()
  const entry = (n: number, answer: string) => `<item><guid>https://rosa.example/${n}</guid><link>https://rosa.example/${n}</link><pubDate>${new Date(Date.UTC(2026, 0, n)).toUTCString()}</pubDate><description>&lt;p>&lt;data class="p-rsvp" value="${answer}">x&lt;/data> &lt;a class="u-in-reply-to" href="${PUB}/post/${id}">e&lt;/a>&lt;/p></description></item>`
  await s.read('https://rosa.example/feed.xml', `<?xml version="1.0"?><rss version="2.0"><channel><title>Rosa</title>${entry(1, 'yes')}${entry(2, 'no')}</channel></rss>`)
  expect(await s.names(id)).toEqual(['Rosa no'])
  s.mention(id, 'https://rosa.example/3', 'maybe', { publishedAt: '2026-01-03T00:00:00.000Z' })
  s.letIn(ann)
  expect(await s.names(id)).toEqual(['Rosa maybe'])
})

test('the page of an event is one to other sites, and tells whose words link to a post', async () => {
  const page = `<ul><li class="post h-event"><a class="u-url" href="https://b.example/1">x</a><span class="p-author h-card"><a class="u-url p-name" href="https://b.example/">Bea</a></span><time class="dt-start" datetime="2099-01-01">x</time><div class="e-content">As <a href="${PUB}/post/1">Ann</a> said</div></li></ul>`
  expect(await readPageResponse(page, 'https://b.example/1', `${PUB}/post/1`)).toMatchObject({ kind: 'mention', authorName: 'Bea', content: expect.stringContaining('said') })
  // Beside an entry it is somebody's next gig, not the page.
  expect(await readPageResponse(`<div class="h-entry"><p class="e-content">Hi</p></div>${page}`, 'https://b.example/1', `${PUB}/post/1`)).toMatchObject({ kind: 'mention', content: '' })
})
