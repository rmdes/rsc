// Events and RSVPs (https://indieweb.org/event, https://indieweb.org/rsvp), first step: shown and answered.
import { expect, test } from 'vitest'
import { eventOf, rsvpOf } from '../src/domain/event.ts'
import { discoverFeed } from '../src/domain/discovery.ts'
import { readCard } from '../src/domain/page-card.ts'
import { createAcquisition } from '../src/logical/acquisition.ts'
import { findAct, withoutAct } from '../src/logical/acts.ts'
import { drainReconciliationAsync } from '../src/logical/reconcile.ts'
import { createVerificationRunner } from '../src/logical/verification.ts'
import { feedItem, makeTestApp } from './approval-helper.ts'

const AT = 'https://events.example/2027/01/club'
// As events.indieweb.org marks one up.
const EVENT = `<div class="h-event"><h1 class="p-name">Web club</h1><time class="dt-start" datetime="2027-01-02T14:00:00+05:30">2 January</time> to <time class="dt-end" datetime="2027-01-02T17:00:00+05:30">17:00</time>
<div class="p-location h-card"><b class="p-name">Underline Center</b>, <span class="p-street-address">1st Main Rd</span>, <span class="p-locality">Bengaluru</span>, <span class="p-country-name">India</span></div>
<a class="u-url" href="${AT}">link</a><div class="e-content"><p>We write together.</p></div></div>`
const CLUB = { start: '2027-01-02T14:00+05:30', end: '2027-01-02T17:00+05:30', place: 'Underline Center, Bengaluru, India' }

test('when: as written, with the zone it was given; nonsense is no event', () => {
  const at = (start: unknown, end?: unknown) => eventOf({ start: [start], ...(end !== undefined && { end: [end] }) })
  expect(at('2013-06-30 12:00', '2013-06-30 18:00:00')).toEqual({ start: '2013-06-30T12:00', end: '2013-06-30T18:00', place: null })
  expect(at('2027-01-23T10:00:00-0800', '12:30')).toMatchObject({ start: '2027-01-23T10:00-08:00', end: '2027-01-23T12:30-08:00' })
  expect(at('2027-01-23T10:00:00.000Z')).toMatchObject({ start: '2027-01-23T10:00Z', end: null })
  expect(at('2027-01-23', '2027-01-24')).toMatchObject({ start: '2027-01-23', end: '2027-01-24' })
  expect(at('2027-01-23T10:00', '2027-01-22T10:00')).toMatchObject({ end: null }) // over before it begins
  for (const v of ['', 'soon', '2027-13-01', '2027-02-31', '2027-01-23T25:00', 'x'.repeat(5000), 5, null]) expect(at(v), String(v).slice(0, 20)).toBeNull()
  expect(eventOf({})).toBeNull()
  expect(eventOf({ start: '2027-01-23', location: 'Some bar in SF' })!.place).toBe('Some bar in SF')
  expect(eventOf({ start: '2027-01-23', location: 'https://meet.example/x' })!.place).toBeNull()
  expect(['YES', ' maybe ', 'interested', 'remote', 5].map(rsvpOf)).toEqual(['yes', 'maybe', 'interested', null, null])
})

test('a page about one event says when and where, without the street; a list or another event says nothing', () => {
  const page = (body: string, url = AT) => readCard(`<html><head><title>Tab</title></head><body>${body}</body></html>`, url)
  expect(page(EVENT)).toMatchObject({ title: 'Web club', summary: 'We write together.', event: CLUB, act: null })
  expect(page(`<article class="h-entry"><a class="u-url" href="${AT}">x</a><div class="p-name">Post</div>${EVENT}</article>`).event).toEqual(CLUB)
  expect(page(EVENT, 'https://events.example/other').event).toBeNull()
  expect(page(`<div class="h-feed">${EVENT}${EVENT.replaceAll('/club', '/two')}</div>`, 'https://events.example/').event).toBeNull()
  expect(page('<div class="h-event"><p class="p-name">No date</p></div>').event).toBeNull()
  const rsvp = page(`<div class="h-entry"><a class="u-url" href="${AT}">x</a> <span class="p-rsvp">Yes</span> <a class="u-in-reply-to" href="https://e.example/1">e</a></div>`)
  expect(rsvp.act).toEqual({ does: 'rsvp', url: 'https://e.example/1', answer: 'yes' })
})

test('a list of events is a feed of them, each with its name, date and place', () => {
  const list = (inner: string) => discoverFeed(`<html><body><div class="h-feed">${inner}</div></body></html>`, 'https://events.example/').hentries
  const [a, b, ...more] = list(EVENT.replace(/<div class="e-content">.*?<\/div>/, '') + EVENT.replaceAll('/club', '/two') + '<div class="h-event"><a class="p-name u-url" href="/3">No date</a></div>')
  expect(more).toEqual([])
  expect(a).toMatchObject({ title: 'Web club', content: '', url: AT, event: CLUB })
  expect(b).toMatchObject({ title: 'Web club', content: 'We write together.', event: CLUB })
  // As RSC marks its own lists: a post that is an event.
  expect(list(EVENT.replace('class="h-event"', 'class="h-entry h-event"'))).toMatchObject([{ title: 'Web club', event: CLUB }])
})

async function setup() {
  const t = await makeTestApp()
  const lookupFn = async () => [{ address: '93.184.216.34' }], now = () => new Date().toISOString()
  // A followed page, read as on a real site; again with another body: what changed there.
  const read = async (url: string, body: string) => {
    const fetchFn = (async () => new Response(body, { headers: { 'content-type': 'text/html' } })) as unknown as typeof fetch
    t.repo.raw.prepare(`INSERT OR IGNORE INTO remote_sources_v2 (id, canonical_url, attribution_mode, operation, governance, provenance, created_at) VALUES (?, ?, 'single_publisher', 'enabled', 'allowed', 'admin_federation', ?)`).run(url, url, now())
    await createAcquisition({ db: t.db, lookupFn, fetchFn }).acquireSource(url, { kind: 'scheduled' }, undefined)
    const { runVerificationBatch } = createVerificationRunner({ db: t.db, store: t.store, lookupFn, fetchFn })
    await drainReconciliationAsync({ store: t.store, now, runVerificationBatch: ({ claim, now }) => runVerificationBatch(claim, now) })
  }
  const lens = (kind: 'public' | 'personal', user?: { id: string; handle: string }) => t.store.snapshot((tx) => tx.projectTimeline({ lens: kind === 'public' ? { kind } : { kind, account: { ...user!, displayName: '' } }, before: null, limit: 50, viewer: { localAccountId: user?.id ?? null } })).timeline
  const item = (id: string) => t.store.snapshot((tx) => tx.projectItem(id, { localAccountId: null }))!
  const member = async (name: string) => {
    const cookie = await t.register(`${name}@x.test`), { user } = await t.me(cookie)
    t.repo.people.stampApproved(user.id, now())
    const go = async (method: string, path: string, body?: unknown) => { const res = await t.send(method, path, cookie, body); return { status: res.status, body: await res.json() as any } }
    return { ...user, go, answer: (post: string, answer: string) => go('POST', '/acts', { does: 'rsvp', answer, post }) }
  }
  return { ...t, read, lens, item, member }
}
const LIST = (inner = EVENT) => `<html><body><div class="h-feed">${inner}</div></body></html>`

test('an event of a followed list is one in the timeline; a new date is a change, and nothing else is', async () => {
  const s = await setup()
  await s.read('https://events.example/', LIST())
  const [event] = s.lens('public')
  expect(event).toMatchObject({ postKind: 'event', title: 'Web club', event: CLUB, updatedAt: null, permalink: AT })
  await s.read('https://events.example/', LIST())
  expect(s.item(event.id).updatedAt).toBeNull()
  await s.read('https://events.example/', LIST(EVENT.replaceAll('01-02T1', '01-09T1')))
  expect(s.item(event.id)).toMatchObject({ event: { start: '2027-01-09T14:00+05:30' }, updatedAt: expect.any(String) })
})

test('an answer: one for each person and event, changed and taken back; seen by who follows, not in public', async () => {
  const s = await setup(), ann = await s.member('ann'), bob = await s.member('bob')
  await s.read('https://events.example/', LIST())
  const [event] = s.lens('public')
  const { status, body: { id } } = await ann.answer(event.id, 'maybe')
  expect(status).toBe(201)
  expect(s.item(id)).toMatchObject({ postKind: 'rsvp', content: '', act: { does: 'rsvp', answer: 'maybe', url: AT, item: { id: event.id, title: 'Web club', event: CLUB } } })
  expect(s.lens('public').map((i) => i.id)).toEqual([event.id])
  expect(s.lens('personal', ann).map((i) => i.id)).toContain(id)
  const answerOf = async (who: typeof ann) => (await who.go('POST', '/numbers', { posts: [event.id] })).body.numbers[event.id].answer ?? null
  expect(await answerOf(ann)).toEqual({ id, is: 'maybe', words: false })
  expect(await answerOf(bob)).toBeNull()
  expect(await ann.answer(event.id, 'yes')).toEqual({ status: 200, body: { id } })
  expect(s.item(id)).toMatchObject({ act: { answer: 'yes' }, updatedAt: expect.any(String) })
  // The event's site is told each time.
  expect(s.repo.raw.prepare(`SELECT count(*) FROM webmention_jobs WHERE post_id = ? AND kind = 'expand'`).pluck().get(id)).toBe(1)
  // Words added later, and then another answer: the words stay.
  expect((await ann.go('POST', '/posts', { content: 'Anyone sharing a car?', act: { does: 'rsvp', answer: 'yes', post: event.id } })).status).toBe(200)
  await ann.answer(event.id, 'no')
  expect(s.item(id)).toMatchObject({ content: 'Anyone sharing a car?', act: { answer: 'no', words: true } })
  expect(s.lens('public').map((i) => i.id)).toContain(id) // with words, as a like with words
  expect((await ann.go('DELETE', `/posts/${id}`)).status).toBe(200)
  expect(await answerOf(ann)).toBeNull()
  for (const answer of ['perhaps', undefined, 5]) expect((await ann.answer(event.id, answer as string)).status).toBe(400)
})

test('another RSC site reads the answer from the feed, and its changes', async () => {
  const s = await setup(), ann = await s.member('ann')
  const event = await feedItem(s, 'https://e.example/feed.xml', 'https://e.example/1')
  await ann.answer(event, 'interested')
  const html = (await (await s.app.request(`/users/${ann.handle}/feed.xml`)).text()).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
  expect(html).toContain('<data class="p-rsvp" value="interested">Interested in going</data> to <a class="u-in-reply-to" href="https://e.example/1">')
  const said = '<p><data class="p-rsvp" value="interested">Interested in going</data> to <a class="u-in-reply-to" href="https://e.example/1">https://e.example/1</a></p>'
  expect(findAct(said)).toEqual({ does: 'rsvp', url: 'https://e.example/1', answer: 'interested' })
  expect(withoutAct(said, 'https://e.example/1')).toBe('')
  expect(withoutAct(`${said}<p>See you!</p>`, 'https://e.example/1')).toBe('<p>See you!</p>')
  // By hand, as the wiki shows it.
  expect(findAct('<p class="p-summary"><a href="https://a.example" class="p-author h-card">Ann</a> RSVPs <span class="p-rsvp">yes</span> to <a href="https://e.example/1" class="u-in-reply-to">Event</a></p>')).toMatchObject({ does: 'rsvp', answer: 'yes' })
  expect(findAct('<p><a href="https://e.example/1" class="u-in-reply-to">Event</a> No thanks.</p>')).toMatchObject({ does: 'reply', answer: null })
})

// ---- found in the review of 31 December ----------------------------------------------------------

test('an event beside a post does not take its page over', () => {
  const page = (body: string) => readCard(`<html><head><title>Tab</title></head><body>${body}</body></html>`, 'https://b.example/soup')
  const post = (inner = '') => `<article class="h-entry"><h1 class="p-name">Soup recipe</h1><a class="u-url" href="/soup">x</a><a class="u-in-reply-to" href="https://c.example/1">re</a><div class="e-content">Boil it.</div>${inner}</article>`
  const gig = '<div class="h-event"><b class="p-name">Next gig</b><time class="dt-start" datetime="2027-01-02">x</time></div>'
  expect(page(post() + gig)).toMatchObject({ title: 'Soup recipe', event: null, act: { does: 'reply' } })
  expect(page(post(gig))).toMatchObject({ title: 'Next gig', event: { start: '2027-01-02' } }) // a theme that puts the event into its post
  expect(page(gig)).toMatchObject({ title: 'Next gig', event: { start: '2027-01-02' } })
})

test('the words before a link stay, unless the link says whether one goes', () => {
  const to = (words: string, more = '') => `<p>${words} <a class="u-in-reply-to" href="https://e.example/1">Bob</a></p>${more}`
  for (const words of ['Never going to', 'No', 'Maybe', 'Yes to', 'Please go to']) expect(withoutAct(to(words), 'https://e.example/1'), words).toBe(to(words))
  expect(withoutAct(to('RSVP <span class="p-rsvp">yes</span> to'), 'https://e.example/1')).toBe('')
  // The answer of somebody who is quoted is not the author's.
  expect(findAct(to('Re', '<blockquote class="h-entry"><span class="p-rsvp">yes</span></blockquote>'))).toMatchObject({ does: 'reply', answer: null })
})

test('of a list, what is over already brings nothing; two dates at one address are two events', async () => {
  const at = (start: string, more = '') => `<div class="h-event"><a class="p-name u-url" href="${AT}">Web club</a><time class="dt-start" datetime="${start}">x</time>${more}</div>`
  const list = (...e: string[]) => discoverFeed(`<html><body><div class="h-feed">${e.join('')}</div></body></html>`, 'https://events.example/').hentries
  expect(list(at('2015-01-02'), at('2099-01-02')).map((e) => e.event!.start)).toEqual(['2099-01-02'])
  expect(list(at('2015-01-02', '<time class="dt-published" datetime="2015-01-01">x</time>'))).toHaveLength(1) // it has its own place in time
  const s = await setup()
  await s.read('https://events.example/', LIST(at('2099-01-02') + at('2099-02-02')))
  expect(s.lens('public').map((i) => i.event?.start).sort()).toEqual(['2099-01-02', '2099-02-02'])
})

test('another answer with the same words is told as well', async () => {
  const s = await setup(), ann = await s.member('ann'), event = await feedItem(s, 'https://e.example/feed.xml', 'https://e.example/1')
  const say = (answer: string) => ann.go('POST', '/posts', { content: 'See you', act: { does: 'rsvp', answer, post: event } })
  const { body: { post: { id } } } = await say('yes')
  s.repo.raw.prepare('DELETE FROM webmention_jobs').run()
  await say('no')
  expect(s.item(id)).toMatchObject({ content: 'See you', act: { answer: 'no' }, updatedAt: expect.any(String) })
  expect(s.repo.raw.prepare(`SELECT count(*) FROM webmention_jobs WHERE post_id = ?`).pluck().get(id)).toBe(1)
})

test('an event read from the page of a post that was hidden since is not told by what is about it', async () => {
  const s = await setup(), ann = await s.member('ann')
  const a = await feedItem(s, 'https://a.example/feed.xml', 'https://a.example/1'), b = await feedItem(s, 'https://b.example/feed.xml', 'https://b.example/1')
  s.repo.raw.prepare(`INSERT INTO link_cards (logical_item_id, state, queued_at, due_at, source_id, kind, asked, url, title, read_at) VALUES (?, 'shown', '1', '1', 'https://b.example/feed.xml', 'own', 'https://b.example/1', 'https://a.example/1', 'T', '1') ON CONFLICT (logical_item_id) DO UPDATE SET state = 'shown', source_id = excluded.source_id, kind = 'own', asked = excluded.asked, url = excluded.url`).run(b)
  s.repo.raw.prepare(`INSERT INTO link_card_events (logical_item_id, event) VALUES (?, ?)`).run(b, JSON.stringify({ start: '2099-01-02', end: null, place: 'Hidden place' }))
  const { body: { id } } = await ann.go('POST', '/acts', { does: 'like', post: b })
  expect(s.item(id).act!.item!.event).toMatchObject({ place: 'Hidden place' })
  s.repo.raw.prepare(`UPDATE logical_items_v2 SET hidden_at = '2026-12-31' WHERE id = ?`).run(a)
  expect(s.item(id).act!.item!.event).toBeNull()
  expect(s.item(b).event).toBeNull()
})
