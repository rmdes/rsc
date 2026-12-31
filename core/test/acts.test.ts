// Kinds of posts (plan 2026-12-31-kinds): what a post does with another page, how RSC learns
// it, and where such a post appears.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import type { PageAnswer } from '../src/domain/fetch-page.ts'
import { readPageCard } from '../src/domain/read-page.ts'
import { createLinkCardWorker } from '../src/link-cards/worker.ts'
import { createAcquisition } from '../src/logical/acquisition.ts'
import { findAct, hasWords, postKindOf, withoutAct } from '../src/logical/acts.ts'
import { isItsText } from '../src/domain/profile.ts'
import { drainReconciliation } from '../src/logical/reconcile.ts'
import { createStreamSource } from '../src/logical/runtime.ts'
import { convertToStructuralTombstone } from '../src/logical/threading.ts'
import { trimSourceToCap } from '../src/logical/tombstones.ts'
import { deleteSource } from '../src/logical/delete-source.ts'
import type { LogicalItemDto } from '../src/logical/types.ts'
import { createSqliteRepository } from '../src/storage/sqlite.ts'
import { makeTestApp, PUB } from './approval-helper.ts'
import { dto } from './dto-helper.ts'

// The parser belongs in the page thread: nothing here may load it.
vi.mock('microformats-parser', () => { throw new Error('microformats-parser loaded in the main thread') })

const X = 'https://garden.example/coast'
const JANE = 'https://jane.example/feed.xml', BOB = 'https://bob.example/feed.xml'
const mark = (does: string, url = X, text = 'Coast paths') => `<a class="u-${does}" href="${url}">${text}</a>`

// ---- the entry's HTML --------------------------------------------------------------

test.each([
  ['in-reply-to', 'reply'], ['repost-of', 'repost'], ['like-of', 'like'], ['bookmark-of', 'bookmark'], ['quotation-of', 'quote'],
])('u-%s says %s', (name, does) => {
  expect(findAct(`<p>${mark(name)}</p>`)).toMatchObject({ does, url: X })
})

test.each<[string, string, string | null]>([
  ['the first one counts', `${mark('like-of')} ${mark('repost-of', 'https://b.example/')}`, X],
  ['a link without the class does not', `<a href="${X}">x</a>`, null],
  ['the class on something that is no link', `<p class="u-like-of">${X}</p>`, null],
  ['inside a cite of somebody else', `<div class="h-cite">${mark('like-of')}</div>`, null],
  ['inside an entry of somebody else', `<div class="u-comment h-entry"><p>${mark('like-of')}</p></div>`, null],
  ['after such a cite', `<div class="h-cite">${mark('like-of', 'https://b.example/')}</div>${mark('like-of')}`, X],
  ['a cite that is itself what is liked', `<div class="u-like-of h-cite"><a class="p-author h-card" href="https://ann.example/">Ann</a>: <a class="u-url p-name" href="${X}">Coast</a></div>`, X],
  ['such a cite without a marked address', `<div class="u-like-of h-cite">by <a href="${X}">Coast</a></div>`, X],
  ['an unquoted, upper-case tag', `<A CLASS=u-like-of HREF=${X}>x</A>`, X],
  ['the # stays', mark('like-of', `${X}#part`), `${X}#part`],
  ['&amp; in the address', mark('like-of', `${X}?a=1&amp;b=2`), `${X}?a=1&b=2`],
  ['a script', mark('like-of', 'javascript:alert(1)'), null],
  ['a password', mark('like-of', 'https://a:b@garden.example/'), null],
  ['a path', mark('like-of', '/coast'), null],
  ['an address that is too long', mark('like-of', `https://garden.example/${'a'.repeat(2100)}`), null],
  ['inside a script or a comment', `<script>'${mark('like-of')}'</script><!-- ${mark('like-of')} --><style>${mark('like-of')}</style>`, null],
  ['past what is read', `${'x'.repeat(50_000)}${mark('like-of')}`, null],
])('%s', (_n, html, url) => {
  expect(findAct(html)?.url ?? null).toBe(url)
})

test.each<[string, string, string]>([
  ['a paragraph that only says it', `<p>Liked ${mark('like-of')}</p>`, ''],
  ['with a colon and a final stop', `<p>Liked: <b>${mark('like-of')}</b>.</p>`, ''],
  ['whatever the marked link says', `<p>${mark('bookmark-of', X, 'This essay changed how I think; read it.')}</p>`, ''],
  ['the link alone', mark('bookmark-of'), ''],
  ['words in another paragraph', `<p>Bookmarked ${mark('bookmark-of')}</p><p>Good <i>maps</i>.</p>`, '<p>Good <i>maps</i>.</p>'],
  ['words after a line break', `In reply to ${mark('in-reply-to')}<br>I agree`, 'I agree'],
  ['a cite with its author and an excerpt', `<div class="u-like-of h-cite">Liked <a class="u-url" href="${X}">Coast</a> by Ann<p>An excerpt.</p></div><p>Mine</p>`, '<p>Mine</p>'],
])('words of its own: %s', (_n, html, rest) => {
  expect(withoutAct(html, X)).toBe(rest)
})

// In doubt it is words, and everything stays.
test.each([
  `<p>I walked there last year. ${mark('like-of')}</p>`,
  `<p>Terrible take: ${mark('bookmark-of')}</p>`,
  `<p>${mark('like-of')} is worth the time</p>`,
  `<p>I really liked ${mark('like-of')}.</p>`,
  `<p>Never liked ${mark('like-of')}</p>`,
  `<p>Jane liked ${mark('like-of')}</p>`,
  `<p>${mark('like-of')} 🔥🔥</p>`,
  `<p>❤️ ${mark('like-of')}</p>`,
  `<p>❤️ Liked ${mark('like-of')}</p>`,
  `<p>Liked <a href="${X}">This essay changed how I think; read it.</a></p>`,
  `<p>Liked <a href="${X}">Coast paths</a></p>`,
  `<p><a href="${X}"><img src="https://jane.example/me.jpg"></a></p>`,
  `<p><img src="https://jane.example/me.jpg"> ${mark('like-of')}</p>`,
  `Liked <a class="u-like-of" href="${X}">Coast paths and then never closed`,
])('in doubt it stays: %s', (html) => {
  expect(withoutAct(html, X)).toBe(html)
})

test('what the page said is found by the address, also without a class', () => {
  for (const text of [X, 'garden.example/coast', '<span>https://</span><span>garden.example/co</span>…']) expect(withoutAct(`<p>Liked <a href="${X}">${text}</a></p><p>Yes</p>`, X)).toBe('<p>Yes</p>')
  expect(withoutAct(`<p>Yes</p>`, X)).toBe('<p>Yes</p>')
})

test('offsets hold with line ends, wide characters and entities before the link', () => {
  expect(withoutAct(`<p>\r\n𝒳 &amp; é\r\n</p>\r\n<p>Liked ${mark('like-of')}</p>\r\n<p>ß</p>`, X)).toBe('<p>\r\n𝒳 &amp; é\r\n</p>\r\n\r\n<p>ß</p>')
})

test.each<[string | null, string, boolean]>([
  ['Liked Coast paths', mark('like-of'), false],
  ['Liked: https://garden.example/coast', mark('like-of'), false],
  ['In reply to Coast paths', '<p>Coast paths</p>'.replace('Coast paths', mark('in-reply-to')), false],
  ['Liked the walk', mark('like-of'), true],
  ['Really liked Coast paths', mark('like-of'), true],
  ['❤️', mark('like-of'), true],
  [null, mark('like-of'), false],
])('title %j over a bare act: words %s', (title, content, words) => {
  expect(hasWords({ title, content, contentMarkdown: null, enclosures: [] }, X)).toBe(words)
})

const MEGA = 1_000_000
test.each<[string, string]>([
  ['a megabyte of <', '<'.repeat(MEGA)],
  ['deep nesting', '<div>'.repeat(MEGA / 5)],
  ['deep nesting and end tags of nothing', `${'<div>'.repeat(5000)}${'</p>'.repeat(6000)}`],
  ['unclosed tags', '<a class="u-like-of" '.repeat(MEGA / 21)],
  ['unclosed marked links', `<a class="u-like-of" href="x">`.repeat(MEGA / 30)],
  ['cites in cites', '<i class="h-cite u-like-of">'.repeat(MEGA / 28)],
  ['unclosed quotes', '<a href="'.repeat(MEGA / 9)],
  ['unclosed scripts', '<script></'.repeat(MEGA / 10)],
  ['comments', '<!--'.repeat(MEGA / 4)],
  ['attributes', `<a ${'x=1 '.repeat(MEGA / 4)}>`],
  ['entities', '&am'.repeat(MEGA / 3)],
  ['dots', '.'.repeat(MEGA)],
  ['spaces', ' '.repeat(MEGA)],
])('hostile HTML costs little: %s', (_n, html) => {
  const from = performance.now()
  const text = `${mark('like-of')}${html}`
  findAct(html)
  findAct(text)
  withoutAct(text, X)
  withoutAct(html, X)
  isItsText('x...', html)
  postKindOf(dto({ origin: 'remote', content: html }))
  expect(performance.now() - from).toBeLessThan(500)
})

// ---- the kind ------------------------------------------------------------------------

const enc = (mimeType: string) => [{ url: 'https://jane.example/f', mimeType, title: null, sizeBytes: null, durationSeconds: null }]
const act = (does: 'reply' | 'repost' | 'like' | 'bookmark' | 'quote') => ({ does, url: X, words: false, answer: null, gone: false, item: null })
test.each<[string, Partial<LogicalItemDto>, string]>([
  ['words', {}, 'note'],
  ['a headline', { title: 'Ice' }, 'article'],
  ['a title that is its text', { title: 'Ice', titleIsText: true }, 'note'],
  ['a headline and a picture', { title: 'Ice', enclosures: enc('image/jpeg') }, 'article'],
  ['a picture', { enclosures: enc('image/jpeg') }, 'photo'],
  ['a picture in the text', { content: '<p>Look</p><img src="https://jane.example/a.jpg">' }, 'photo'],
  ['a picture in the markdown', { content: '', contentMarkdown: '![me](https://jane.example/a.jpg)' }, 'photo'],
  ['a counting pixel', { content: '<img src="https://jane.example/a.gif" width="1" height="1">' }, 'note'],
  ['a headline and a sound', { title: 'Episode 1', enclosures: enc('audio/mpeg') }, 'recording'],
  ['a video goes before a sound', { enclosures: [...enc('audio/mpeg'), ...enc('video/mp4')] }, 'video'],
  ['a like of a video, with one', { act: act('like'), enclosures: enc('video/mp4') }, 'like'],
  ['a quote', { act: act('quote'), title: 'Ice' }, 'quote'],
  ['an answer here', { parentLogicalItemId: 'x', enclosures: enc('video/mp4') }, 'reply'],
  ['an answer elsewhere', { inReplyToRef: 'tag:x,2026:1' }, 'reply'],
  ['an answer that only its link says', { act: act('reply') }, 'reply'],
])('kind: %s', (_n, over, kind) => {
  expect(postKindOf(dto({ origin: 'remote', ...over }))).toBe(kind)
})

test.each<[string, string, boolean]>([
  ['The first words of it...', 'The first words of it are here.', true],
  ['The first wor…', 'The first words', true],
  ['The first words …', 'The first words of it', true],
  ['All of it', 'All of it', true],
  ['All of', 'All of it', false],
  ['Another...', 'The first words', false],
  ['Ice', '', false],
])('title %j of %j is its text: %s', (title, text, is) => {
  expect(isItsText(title, text)).toBe(is)
})

// ---- a site, its feeds and the pages outside ----------------------------------------------

const MIN = 60_000, DAY = 86_400_000
interface Entry { link: string; guid?: string; title?: string; text?: string; markdown?: string; reply?: string; date?: string; enclosure?: string }

async function setup() {
  const t = await makeTestApp()
  const { raw } = t.repo
  const time = { at: Date.parse('2026-12-31T10:00:00.000Z') }
  const iso = () => new Date(time.at).toISOString()
  const web: Record<string, string | PageAnswer> = {}
  const fetchPage = vi.fn(async (url: string): Promise<PageAnswer> => {
    const a = web[url] ?? { kind: 'gone' }
    return typeof a === 'string' ? { kind: 'page', html: a, url } : a
  })
  const item = (id: string) => t.store.snapshot((tx) => tx.projectItem(id, { localAccountId: null }))
  const worker = createLinkCardWorker({ store: t.service.linkCards, publicUrl: PUB, itemOf: item, fetchPage, fetchJson: async () => ({ kind: 'gone' }), readCard: readPageCard, now: () => new Date(time.at) })
  const { user } = await t.me(await t.register('ann@x.test'))
  t.repo.people.stampApproved(user.id, iso())
  const ann = (await t.repo.getUser(user.id))!

  const source = (url: string, governance = 'allowed', federated = false) => {
    raw.prepare(`INSERT INTO remote_sources_v2 (id, canonical_url, attribution_mode, operation, governance, provenance, created_at) VALUES (?, ?, 'single_publisher', 'enabled', ?, 'admin_federation', ?)`).run(url, url, governance, iso())
    raw.prepare(`INSERT INTO source_subscriptions_v2 (id, owner_id, source_id, state, created_at) VALUES (?, ?, ?, 'active', ?)`).run(url, ann.id, url, iso())
    if (federated) raw.prepare(`INSERT INTO federation_relationships_v2 (source_id, status, created_at, updated_at) VALUES (?, 'approved', ?, ?)`).run(url, iso(), iso())
  }
  const settle = () => drainReconciliation({ store: t.store, now: iso })
  // Reads the feed and gives the ids of its posts.
  const read = async (url: string, ...entries: Entry[]) => {
    if (!raw.prepare(`SELECT 1 FROM remote_sources_v2 WHERE id = ?`).get(url)) source(url)
    time.at += MIN
    const items = entries.map((e, i) =>
      `<item>${e.title === undefined ? '' : `<title>${e.title}</title>`}<link>${e.link}</link><guid isPermaLink="false">${e.guid ?? e.link}</guid><description><![CDATA[${e.text ?? ''}]]></description>${e.markdown ? `<source:markdown><![CDATA[${e.markdown}]]></source:markdown>` : ''}${e.reply ? `<source:inReplyTo>${e.reply}</source:inReplyTo>` : ''}${e.enclosure ? `<enclosure url="https://jane.example/f" type="${e.enclosure}" length="9"/>` : ''}<pubDate>${e.date ?? new Date(time.at - (i + 1) * 1000).toUTCString()}</pubDate></item>`)
    const xml = `<?xml version="1.0"?><rss version="2.0" xmlns:source="http://source.scripting.com/"><channel><title>${new URL(url).host}</title><link>${new URL('/', url)}</link>${items.join('')}</channel></rss>`
    await createAcquisition({ db: t.db, now: iso, lookupFn: async () => [{ address: '93.184.216.34' }], fetchFn: (async () => new Response(xml)) as unknown as typeof fetch }).acquireSource(url, { kind: 'scheduled' }, undefined)
    settle()
    return entries.map((e) => raw.prepare(`SELECT ik.logical_item_id FROM deliveries_v2 d JOIN logical_identity_keys_v2 ik ON ik.kind = 'delivery' AND ik.key = d.id WHERE d.source_id = ? AND d.key = ?`).pluck().get(url, e.guid ?? e.link) as string)
  }
  const one = async (url: string, e: Entry) => (await read(url, e))[0]
  const write = (content: string, replyToId: string | null = null) => t.store.createLocalPost({ author: ann, content, replyToId, now: iso(), publicUrl: PUB }).id
  const row = (id: string) => raw.prepare(`SELECT does, about, words, by_feed AS byFeed FROM item_acts WHERE logical_item_id = ?`).get(id)
  const work = (ms = MIN) => { time.at += ms; return worker.runDue() }
  const timeline = (lens: object, limit = 50) => t.store.snapshot((tx) => tx.projectTimeline({ lens: lens as never, before: null, limit, viewer: { localAccountId: null } }))
  const ids = (lens: object, limit?: number) => timeline(lens, limit).timeline.map((i) => i.id)
  const hide = (id: string) => raw.prepare(`UPDATE logical_items_v2 SET hidden_at = ? WHERE id = ?`).run(iso(), id)
  const govern = (url: string, to: string) => raw.prepare(`UPDATE remote_sources_v2 SET governance = ? WHERE id = ?`).run(to, url)
  return { ...t, raw, time, iso, web, fetchPage, item, ann, source, settle, read, one, write, row, work, timeline, ids, hide, govern }
}
const page = (does: string, target: string, own: string, words = '') =>
  `<title>Jane</title><article class="h-entry"><div class="u-${does} h-cite"><a class="u-url" href="${target}">there</a></div><div class="e-content">${words}</div><a class="u-url" href="${own}">1</a></article>`
const plain = (title: string) => `<title>${title}</title><meta name="description" content="A summary.">`
const DEED = 'https://jane.example/deeds/1'

// ---- from the feed ---------------------------------------------------------------------

test('a link with the class makes the post a like, a repost and so on; the words stay, the block that says it does not', async () => {
  const s = await setup()
  const [bare, worded] = await s.read(JANE, { link: DEED, text: `<p>Liked ${mark('like-of')}</p>` }, { link: `${DEED}2`, title: 'Good maps of...', text: `<p>Bookmarked ${mark('bookmark-of')}</p><p>Good maps of the coast.</p>` })
  expect(s.item(bare)).toMatchObject({ postKind: 'like', title: null, content: '', act: { does: 'like', url: X, words: false, gone: false, item: null } })
  expect(s.item(worded)).toMatchObject({ postKind: 'bookmark', titleIsText: true, content: '<p>Good maps of the coast.</p>', act: { does: 'bookmark', words: true } })
  expect(s.raw.prepare(`SELECT CAST(canonical_material AS TEXT) FROM observation_versions_v2`).pluck().all().join()).toContain('Bookmarked')
})

test('an attached picture, sound or video is something of its own, a file is not', async () => {
  const s = await setup()
  const got = await s.read(JANE, ...['image/jpeg', 'audio/mpeg', 'video/mp4', 'application/pdf'].map((enclosure, i) => ({ link: `${DEED}${i}`, text: `<p>${mark('bookmark-of')}</p>`, enclosure })))
  expect(got.map((id) => s.item(id)!.act!.words)).toEqual([true, true, true, false])
  expect(s.ids({ kind: 'public' })).toEqual(got.slice(0, 3))
  // Also when its page says it. (Without a title no page is read for a post with an attachment.)
  s.web[`${DEED}p`] = page('bookmark-of', X, `${DEED}p`)
  const id = await s.one(JANE, { link: `${DEED}p`, title: 'Coast paths', text: '', enclosure: 'audio/mpeg' })
  await s.work()
  expect(s.item(id)).toMatchObject({ postKind: 'bookmark', act: { words: true } })
})

test('a title is words of its own unless it says no more than the block', async () => {
  const s = await setup()
  const text = `<p>Liked ${mark('like-of')}</p>`
  const got = await s.read(JANE, ...['Liked: Coast paths', 'Coast paths', 'My summer'].map((title, i) => ({ link: `${DEED}${i}`, title, text })))
  expect(got.map((id) => s.item(id)!.act!.words)).toEqual([false, false, true])
  expect(got.map((id) => s.item(id)!.titleIsText)).toEqual([true, true, false])
})

test('markdown that would say it again goes when the block goes from the HTML', async () => {
  const s = await setup()
  const id = await s.one(JANE, { link: DEED, text: `<p>Liked ${mark('like-of')}</p><p>Yes</p>`, markdown: `Liked [Coast paths](${X})\n\nYes` })
  expect(s.item(id)).toMatchObject({ content: '<p>Yes</p>', contentMarkdown: null })
  const kept = await s.one(BOB, { link: 'https://bob.example/1', text: `<p>${mark('like-of')} is good</p>`, markdown: `[Coast](${X}) is good` })
  expect(s.item(kept)).toMatchObject({ contentMarkdown: `[Coast](${X}) is good`, act: { words: true } })
})

test('an entry with a parent is a reply and gets no row', async () => {
  const s = await setup()
  const id = await s.one(JANE, { link: DEED, text: `<p>Liked ${mark('like-of')}</p>`, reply: 'https://bob.example/1' })
  expect(s.row(id)).toBeUndefined()
  expect(s.item(id)).toMatchObject({ postKind: 'reply', act: null })
  const mine = s.write('hello')
  expect(s.item(s.write('yes', mine))).toMatchObject({ postKind: 'reply', act: null, titleIsText: false })
  expect(s.item(mine)).toMatchObject({ postKind: 'note', act: null })
})

test('an edit is followed: another address, other words, no act any more, and one that is new', async () => {
  const s = await setup()
  const date = new Date(s.time.at).toUTCString()
  const say = (text: string) => s.one(JANE, { link: DEED, text, date })
  const id = await say(mark('like-of'))
  s.web[X] = plain('Coast paths')
  await s.work()
  expect(s.item(id)!.linkCard).toMatchObject({ url: X, title: 'Coast paths' })
  await say(`<p>${mark('repost-of', `${X}2`)}</p><p>Yes</p>`)
  expect(s.row(id)).toEqual({ does: 'repost', about: `${X}2`, words: 1, byFeed: 1 })
  expect(s.item(id)!.linkCard).toBeNull() // that of the page before is not this one's
  s.web[`${X}2`] = plain('More paths')
  await s.work()
  expect(s.item(id)!.linkCard).toMatchObject({ title: 'More paths' })
  await say('Only words')
  expect(s.item(id)).toMatchObject({ postKind: 'note', act: null })
  await say(mark('bookmark-of'))
  expect(s.item(id)).toMatchObject({ postKind: 'bookmark' })
})

test('what the shown copy says counts; a copy nobody sees changes nothing, until it is the one shown', async () => {
  const s = await setup()
  // One post in two feeds of one site.
  const [A, B] = ['https://rss.example/users/rss.xml', 'https://rss.example/users/jane/feed.xml']
  const id = await s.one(A, { link: 'https://rss.example/1', text: 'Only words' })
  expect(await s.one(B, { link: 'https://rss.example/1', text: mark('like-of') })).toBe(id)
  expect(s.item(id)).toMatchObject({ postKind: 'note', act: null })
  const allow = async (url: string, action: string) => s.send('POST', `/admin/sources/${encodeURIComponent(url)}/${action}`, await s.admin(), { commandId: `${url}${action}`, category: 'operator_policy' })
  expect((await allow(A, 'quarantine')).status).toBe(200)
  s.settle()
  expect(s.item(id)).toMatchObject({ postKind: 'like' })
  // And when the shown copy goes for good.
  s.db.write((tx) => deleteSource(tx, { sourceId: B, block: false, actorId: 'boss', now: s.iso() }))
  expect((await allow(A, 'allow')).status).toBe(200)
  s.settle()
  expect(s.item(id)).toMatchObject({ postKind: 'note', act: null })
})

// ---- from its own page ---------------------------------------------------------------------

test('without a word in the feed its own page says it; the act stays when the card goes, and after a poll that brings nothing new', async () => {
  const s = await setup()
  s.web[DEED] = page('like-of', X, DEED)
  s.web[X] = plain('Coast paths')
  const id = await s.one(JANE, { link: DEED })
  expect(s.item(id)).toMatchObject({ postKind: 'note', act: null })
  await s.work()
  expect(s.row(id)).toEqual({ does: 'like', about: X, words: 0, byFeed: 0 })
  expect(s.item(id)).toMatchObject({ postKind: 'like', act: { does: 'like', url: X }, linkCard: { kind: 'link', url: X, title: 'Coast paths' } })
  expect(s.item(id)!.linkCard).not.toHaveProperty('does')
  await s.one(JANE, { link: DEED, date: new Date(s.time.at - MIN).toUTCString() })
  expect(s.item(id)!.postKind).toBe('like')
  s.service.linkCards.remove(id)
  await s.repo.setSetting('link_cards', 'off')
  expect(s.item(id)).toMatchObject({ postKind: 'like', linkCard: null })
  // Words are looked at again when the text changes.
  await s.one(JANE, { link: DEED, text: 'A good one' })
  expect(s.row(id)).toMatchObject({ does: 'like', words: 1, byFeed: 0 })
})

test('when the entry changes, its page is read again and what it says now counts, also nothing', async () => {
  const s = await setup()
  const date = new Date(s.time.at).toUTCString()
  const say = async (e: Partial<Entry> = {}) => { const id = await s.one(JANE, { link: DEED, date, ...e }); await s.work(); return id }
  const read = () => s.fetchPage.mock.calls.splice(0).map(([u]) => u)
  s.web[DEED] = page('like-of', X, DEED)
  s.web[X] = plain('Coast paths')
  s.web[`${X}2`] = plain('More paths')
  const id = await say()
  expect(read()).toEqual([DEED, X])
  await say()
  expect(read()).toEqual([]) // nothing new
  s.web[DEED] = page('bookmark-of', `${X}2`, DEED)
  await say({ text: 'A good one' })
  expect(read()).toEqual([DEED, `${X}2`])
  expect(s.item(id)).toMatchObject({ postKind: 'bookmark', act: { url: `${X}2`, words: true }, linkCard: { title: 'More paths' } })
  s.web[DEED] = `<title>Jane</title><article class="h-entry"><div class="e-content">A plain note now</div><a class="u-url" href="${DEED}">1</a></article>`
  await say({ text: 'A plain note now' })
  expect(read()).toEqual([DEED])
  expect(s.item(id)).toMatchObject({ postKind: 'note', act: null, linkCard: null })
})

test('another address: that page is asked; one that is not on the site of the feed says nothing', async () => {
  const s = await setup()
  const date = new Date(s.time.at).toUTCString()
  const say = async (link: string) => { const id = await s.one(JANE, { link, guid: 'one', date }); await s.work(); return id }
  s.web[DEED] = page('like-of', X, DEED)
  s.web[`${DEED}new`] = page('repost-of', X, `${DEED}new`)
  const id = await say(DEED)
  await say(`${DEED}new`)
  expect(s.item(id)!.postKind).toBe('repost')
  s.web['https://b.example/1'] = page('like-of', X, 'https://b.example/1')
  await say('https://b.example/1')
  expect(s.item(id)).toMatchObject({ postKind: 'note', act: null, linkCard: { url: 'https://b.example/1' } })
})

test('a page that cannot be read when the entry changed takes nothing away; what the feed says goes before it', async () => {
  const s = await setup()
  const date = new Date(s.time.at).toUTCString()
  s.web[DEED] = page('like-of', X, DEED)
  const id = await s.one(JANE, { link: DEED, date })
  await s.work()
  s.web[DEED] = { kind: 'unreachable', why: 'x' }
  await s.one(JANE, { link: DEED, date, text: 'Yes' })
  await s.work()
  await s.work(DAY / 4)
  expect(s.item(id)!.postKind).toBe('like')
  s.web[DEED] = page('like-of', X, DEED)
  await s.one(JANE, { link: DEED, date, text: mark('repost-of') })
  await s.work()
  expect(s.row(id)).toMatchObject({ does: 'repost', byFeed: 1 })
})

test('the act is saved before the page it is about is read, and stays when that one cannot be', async () => {
  const s = await setup()
  s.web[DEED] = page('bookmark-of', X, DEED)
  s.web[X] = { kind: 'unreachable', why: 'x' }
  const id = await s.one(JANE, { link: DEED })
  await s.work()
  expect(s.item(id)).toMatchObject({ postKind: 'bookmark', linkCard: null })
  await s.work(11 * MIN)
  expect(s.item(id)).toMatchObject({ postKind: 'bookmark', linkCard: null })
  expect(s.fetchPage.mock.calls.map(([u]) => u)).toEqual([DEED, X, DEED, X])
})

test('the feed beats the page, also when it says so while the page is read', async () => {
  const s = await setup()
  s.web[DEED] = page('like-of', 'https://b.example/', DEED)
  const id = await s.one(JANE, { link: DEED })
  s.fetchPage.mockImplementationOnce(async () => {
    await s.one(JANE, { link: DEED, text: mark('repost-of') })
    return { kind: 'page', html: s.web[DEED] as string, url: DEED }
  })
  await s.work()
  await s.work(DAY / 4)
  expect(s.row(id)).toMatchObject({ does: 'repost', about: X, byFeed: 1 })
})

test('a link blog\'s bare link to somebody\'s like is no like of the link blog, nor when its own address leads there', async () => {
  const s = await setup()
  s.web[DEED] = page('like-of', X, DEED)
  const blog = await s.one('https://links.example/feed.xml', { link: DEED })
  const moved = await s.one(BOB, { link: 'https://bob.example/go' })
  s.web['https://bob.example/go'] = { kind: 'page', html: s.web[DEED] as string, url: DEED }
  await s.work()
  expect([blog, moved].map((id) => s.row(id))).toEqual([undefined, undefined])
  expect([blog, moved].map((id) => s.item(id)!.linkCard?.url)).toEqual([DEED, DEED])
  // What was read for them says nothing for Jane's own post, which still becomes one.
  const own = await s.one(JANE, { link: DEED })
  await s.work()
  expect(s.item(own)!.postKind).toBe('like')
})

test('one reading serves the next post with the same address', async () => {
  const s = await setup()
  s.web[DEED] = page('like-of', X, DEED)
  s.web[X] = plain('Coast paths')
  const a = await s.one(JANE, { link: DEED })
  await s.work()
  const b = await s.one('https://jane.example/likes.xml', { link: DEED })
  await s.work()
  expect(b).not.toBe(a)
  expect(s.fetchPage).toHaveBeenCalledTimes(2)
  for (const id of [a, b]) expect(s.item(id)).toMatchObject({ postKind: 'like', linkCard: { title: 'Coast paths' } })
})

// ---- a real feed ---------------------------------------------------------------------------

// As an Indiekit site writes them: the feed has an address and a date, the page the rest.
test('the entries of an Indiekit feed all get their kind', async () => {
  const s = await setup()
  const at = (path: string) => `https://jane.example/${path}`
  const entry = (own: string, body: string) => `<!doctype html><html><head><title>Jane</title><meta property="og:image" content="${at('og.png')}"></head><body>
    <header class="h-card"><a class="u-url p-name" href="${at('')}">Jane</a></header>
    <main><article class="h-entry"><time class="dt-published" datetime="2026-12-31T09:00:00Z"></time>${body}<a class="u-url" href="${own}">permalink</a>
    <div class="u-comment h-cite"><a class="u-like-of" href="https://b.example/">no</a></div></article></main></body></html>`
  const cite = (name: string, url: string) => `<p class="u-${name} h-cite"><a class="u-url" href="${url}">${url}</a></p>`
  s.web[at('likes/1')] = entry(at('likes/1'), cite('like-of', `${X}1`))
  s.web[at('bookmarks/1')] = entry(at('bookmarks/1'), cite('bookmark-of', `${X}2`))
  s.web[at('reposts/1')] = entry(at('reposts/1'), cite('repost-of', `${X}3`))
  s.web[at('replies/1')] = entry(at('replies/1'), cite('in-reply-to', `${X}4`))
  s.web[at('replies/2')] = entry(at('replies/2'), `${cite('in-reply-to', `${X}5`)}<div class="e-content"><p>That path is closed in winter, sadly.</p></div>`)
  s.web[at('bookmarks/2')] = entry(at('bookmarks/2'), `${cite('bookmark-of', `${X}6`)}<div class="e-content"><p>A map of every hut on the coast.</p></div>`)
  s.web[at('articles/1')] = entry(at('articles/1'), '<h1 class="p-name">A week of walking</h1><div class="e-content"><p>Day one.</p></div>')
  for (let i = 1; i < 7; i++) s.web[`${X}${i}`] = plain(`Page ${i}`)
  const got = await s.read(JANE,
    { link: at('likes/1') }, { link: at('bookmarks/1') }, { link: at('reposts/1') }, { link: at('replies/1') },
    { link: at('replies/2'), title: 'That path is closed in...', text: '<p>That path is closed in winter, sadly.</p>' },
    { link: at('bookmarks/2'), title: 'A map of every hut on the...', text: '<p>A map of every hut on the coast.</p>' },
    { link: at('photos/1'), title: 'The view', text: `<img src="${at('a.jpg')}"><p>The view</p>` },
    { link: at('notes/1'), text: '<p>Good morning</p>' },
    { link: at('articles/1'), title: 'A week of walking', text: '<p>Day one.</p>' })
  await s.work()
  const items = got.map((id) => s.item(id)!)
  expect(items.map((i) => i.postKind)).toEqual(['like', 'bookmark', 'repost', 'reply', 'reply', 'bookmark', 'photo', 'note', 'article'])
  expect(items.map((i) => i.act && [i.act.url, i.act.words])).toEqual([[`${X}1`, false], [`${X}2`, false], [`${X}3`, false], [`${X}4`, false], [`${X}5`, true], [`${X}6`, true], null, null, null])
  expect(items.map((i) => i.titleIsText)).toEqual([false, false, false, false, true, true, true, false, false])
  expect(items.slice(0, 6).map((i) => i.linkCard?.title)).toEqual(['Page 1', 'Page 2', 'Page 3', 'Page 4', 'Page 5', 'Page 6'])
})

// ---- what it is about --------------------------------------------------------------------------

test('a post that RSC has is given as it is now, without a card; http, www. and a # lead to it too', async () => {
  const s = await setup()
  const link = 'https://bob.example/1'
  const post = await s.one(BOB, { link, title: 'Huts &amp;amp; paths', text: `<p>Open <b>all year</b>.</p><img src="https://bob.example/p.gif" width="1" height="1"><img src="https://bob.example/hut.jpg">` })
  const [id] = await s.read(JANE, ...['https://bob.example/1', 'http://bob.example/1', 'https://www.bob.example/1', 'https://bob.example/1#two'].map((u, i) => ({ link: `${DEED}${i}`, text: mark('like-of', u) })))
  expect(s.item(id)!.act).toEqual({ does: 'like', url: link, words: false, answer: null, gone: false, item: { id: post, author: 'bob.example', person: false, title: 'Huts & paths', text: 'Open all year.', picture: 'https://bob.example/hut.jpg', event: null } })
  expect(s.ids({ kind: 'personal', account: s.ann }).map((i) => s.item(i)!.act?.item?.id).filter(Boolean)).toEqual([post, post, post, post])
  await s.work()
  expect(s.fetchPage).not.toHaveBeenCalled()
  await s.one(BOB, { link, title: 'Huts', text: 'Closed.' })
  expect(s.item(id)!.act!.item).toMatchObject({ title: 'Huts', text: 'Closed.', picture: null })
})

test('a part of a page goes before the page', async () => {
  const s = await setup()
  const day = 'https://bob.example/2026/12/31'
  const [a, b] = await s.read(BOB, { link: `${day}#a`, guid: `${day}#a`, text: 'One' }, { link: `${day}#b`, guid: `${day}#b`, text: 'Two' })
  const got = await s.read(JANE, { link: DEED, text: mark('like-of', `${day}#b`) }, { link: `${DEED}2`, text: mark('like-of', `${day}#a`) })
  expect(got.map((id) => s.item(id)!.act!.item?.id)).toEqual([b, a])
})

test('a post written here, by the address it has on this site; a post from elsewhere has one here too', async () => {
  const s = await setup()
  const mine = s.write('Ferns *uncurl* at night.')
  const far = await s.one(BOB, { link: 'https://bob.example/1', text: 'Far' })
  const [a, b, none, other] = await s.read(JANE, ...[`${PUB}/post/${mine}`, `${PUB}/post/${far}`, `${PUB}/post/nothing`, `${PUB}/u/ann`].map((u, i) => ({ link: `${DEED}${i}`, text: mark('repost-of', u) })))
  expect(s.item(a)!.act).toMatchObject({ gone: false, item: { id: mine, author: s.ann.displayName, person: true, title: null, text: 'Ferns uncurl at night.', picture: null } })
  expect(s.item(b)!.act).toMatchObject({ gone: false, item: { id: far, text: 'Far' } })
  expect(s.item(none)!.act).toMatchObject({ gone: true, item: null })
  expect(s.item(other)!.act).toMatchObject({ gone: false, item: null })
  await s.work()
  expect(s.fetchPage).not.toHaveBeenCalledWith(expect.stringContaining(PUB))
})

test('a post that likes itself is not given inside itself; what it is about comes without its own act', async () => {
  const s = await setup()
  const id = await s.one(JANE, { link: DEED, text: mark('like-of', DEED) })
  expect(s.item(id)!.act).toMatchObject({ gone: false, item: null })
  const second = await s.one(BOB, { link: 'https://bob.example/1', text: mark('like-of', DEED) })
  expect(s.item(second)!.act!.item).toMatchObject({ id })
  expect(s.item(second)!.act!.item).not.toHaveProperty('act')
})

test('the text is one line of plain words, cut', async () => {
  const s = await setup()
  await s.one(BOB, { link: 'https://bob.example/1', text: `<script>evil()</script><p>${'Long words. '.repeat(500)}</p>` })
  const id = await s.one(JANE, { link: DEED, text: mark('like-of', 'https://bob.example/1') })
  const { text } = s.item(id)!.act!.item!
  expect(text).toMatch(/^Long words\. .*…$/)
  expect(text.length).toBeLessThanOrEqual(300)
})

// Everything that core gives out, as one text.
function everything(s: Awaited<ReturnType<typeof setup>>, ids: string[]) {
  const stream = createStreamSource(s.db, PUB)
  const { generation } = stream.current()
  return JSON.stringify([
    ...[{ kind: 'public' }, { kind: 'federated' }, { kind: 'personal', account: s.ann }, { kind: 'local_author', account: s.ann }].map((l) => s.timeline(l)),
    ids.map((id) => [s.item(id), s.store.snapshot((tx) => tx.projectThread(id, { localAccountId: null }))]),
    s.store.snapshot((tx) => tx.projectForYou({ userId: s.ann.id, before: null, limit: 50 })),
    ids.map((_, i) => stream.batch({ afterSequence: s.raw.prepare(`SELECT max(sequence) FROM logical_journal_v2`).pluck().get() as number - i - 1, generation, viewer: { localAccountId: null }, limit: 1 })),
  ])
}

test.each<[string, (s: Awaited<ReturnType<typeof setup>>, id: string) => unknown]>([
  ['hidden', (s, id) => s.hide(id)],
  ['hidden, and then dropped as too old', (s, id) => {
    s.hide(id)
    s.db.write((tx) => trimSourceToCap(tx, { sourceId: BOB, maxCount: 0, maxAgeDays: 1, now: new Date(s.time.at + 3 * DAY).toISOString() }))
  }],
  ['blocked', (s) => s.govern(BOB, 'blocked')],
  ['waiting', (s) => s.govern(BOB, 'quarantined')],
  ['purged', (s) => s.db.write((tx) => deleteSource(tx, { sourceId: BOB, block: true, actorId: 'boss', now: s.iso() }))],
])('a post that is %s shows no word of itself, also not from a card that was stored before', async (_n, away) => {
  const s = await setup()
  const link = 'https://bob.example/1'
  const secret = `<title>SECRET</title><meta name="description" content="SECRET words"><meta property="og:image" content="https://bob.example/SECRET.jpg">`
  s.web[link] = secret
  // Its page is read for three posts before the post itself arrives here.
  const like = await s.one(JANE, { link: DEED, text: mark('like-of', link) })
  const worded = await s.one(JANE, { link: `${DEED}2`, text: `<p>${mark('bookmark-of', link)}</p><p>Mine</p>` })
  const note = await s.one(JANE, { link: `${DEED}3`, text: `<p>Look: <a href="http://www.bob.example/1">there</a></p>` })
  s.web['http://www.bob.example/1'] = secret
  const card = s.service.pageCards.add(s.ann.id, { asked: link, url: link, title: 'SECRET', summary: null, author: null, authorPhoto: null, picture: null }, s.iso())
  const answer = s.store.createLocalPost({ author: s.ann, content: 'Yes', replyToId: null, replyPage: { url: link, cardId: card.id }, now: s.iso(), publicUrl: PUB }).id
  expect(s.item(answer)!.pageCard?.title).toBe('SECRET')
  await s.work()
  expect(s.item(like)!.linkCard?.title).toBe('SECRET')
  expect(s.item(note)!.linkCard?.title).toBe('SECRET')
  const id = await s.one(BOB, { link, title: 'SECRET', text: 'SECRET words' })
  await s.work()
  const all = [like, worded, note, answer]
  expect(s.item(like)).toMatchObject({ linkCard: null, act: { item: { id, title: 'SECRET' } } })
  await away(s, id)
  expect(everything(s, all)).not.toContain('SECRET')
  expect(s.item(worded)).toMatchObject({ content: '<p>Mine</p>', act: { item: null } })
  // Its address may hold the words of its title.
  if (!_n.startsWith('purged') && !_n.includes('dropped')) expect(s.item(like)!.act).toMatchObject({ gone: true, url: null })
})

test('a card is kept back also when the address that was asked, not the one that answered, is the hidden post', async () => {
  const s = await setup()
  const link = 'https://bob.example/1', there = 'https://bob.example/1/slug'
  s.web[link] = { kind: 'page', url: there, html: plain('SECRET') }
  const note = await s.one(JANE, { link: DEED, text: `<p>Look <a href="${link}">there</a></p>` })
  await s.work()
  const card = s.service.pageCards.add(s.ann.id, { asked: link, url: there, title: 'SECRET', summary: null, author: null, authorPhoto: null, picture: null }, s.iso())
  const answer = s.store.createLocalPost({ author: s.ann, content: 'Yes', replyToId: null, replyPage: { url: there, cardId: card.id }, now: s.iso(), publicUrl: PUB }).id
  const id = await s.one(BOB, { link, text: 'x' })
  expect([s.item(note)!.linkCard?.title, s.item(answer)!.pageCard?.title]).toEqual(['SECRET', 'SECRET'])
  s.hide(id)
  expect(everything(s, [note, answer])).not.toContain('SECRET')
  s.db.write((tx) => deleteSource(tx, { sourceId: BOB, block: true, actorId: 'boss', now: s.iso() }))
  expect(everything(s, [note, answer])).not.toContain('SECRET')
})

test('a post written here that was deleted is gone, not empty', async () => {
  const s = await setup()
  const mine = s.write('SECRET words')
  const id = await s.one(JANE, { link: DEED, text: mark('like-of', `${PUB}/post/${mine}`) })
  expect(s.item(id)!.act!.item!.text).toBe('SECRET words')
  s.store.deleteLocalPost({ postId: mine, actor: { kind: 'author' }, now: s.iso() })
  expect(s.item(id)!.act).toMatchObject({ gone: true, item: null })
  expect(everything(s, [id])).not.toContain('SECRET')
})

test('a purged act leaves no row, also when a reply keeps its place', async () => {
  const s = await setup()
  const id = await s.one(JANE, { link: DEED, text: `<p>${mark('repost-of')}</p><p>Yes</p>` })
  s.write('indeed', id)
  s.db.write((tx) => convertToStructuralTombstone(tx, id))
  expect(s.row(id)).toBeUndefined()
})

// ---- where they appear ---------------------------------------------------------------------------

test('likes and bookmarks without words are only in Following and on the page of the feed, and do not shorten a page', async () => {
  const s = await setup()
  s.source(JANE, 'allowed', true)
  const words = '<p>Yes</p>'
  const deeds = ['like-of', 'bookmark-of', 'repost-of', 'in-reply-to', 'quotation-of'].flatMap((d) => [`<p>${mark(d)}</p>`, `<p>${mark(d)}</p>${words}`])
  const got = await s.read(JANE, ...deeds.map((text, i) => ({ link: `${DEED}${i}`, text })))
  const publicly = got.filter((_, i) => i !== 0 && i !== 2)
  expect(s.ids({ kind: 'public' })).toEqual(publicly)
  expect(s.ids({ kind: 'federated' })).toEqual(publicly)
  expect(s.ids({ kind: 'federated' }, 3)).toEqual(publicly.slice(0, 3))
  expect(s.ids({ kind: 'personal', account: s.ann })).toEqual(got)
  const publisher = s.raw.prepare(`SELECT id FROM remote_publishers_v2`).pluck().get()
  expect(s.ids({ kind: 'publisher', publisher: { id: publisher } })).toEqual(got)
})

test('nobody can answer a like, bookmark or repost without words; what counts replies does not ask this', async () => {
  const s = await setup()
  const deeds = ['like-of', 'bookmark-of', 'repost-of', 'in-reply-to', 'quotation-of']
  const got = await s.read(JANE, ...deeds.flatMap((d) => [`<p>${mark(d)}</p>`, `<p>${mark(d)}</p><p>Yes</p>`]).map((text, i) => ({ link: `${DEED}${i}`, text })))
  expect(got.map((id) => s.store.replyTargetVisible(id))).toEqual([false, true, false, true, false, true, true, true, true, true])
})

test('the timeline asks for the act by its key', async () => {
  const s = await setup()
  const prepare = vi.spyOn(s.raw, 'prepare')
  s.timeline({ kind: 'federated' })
  const sql = prepare.mock.calls.map(([q]) => q).find((q) => q.includes('item_acts'))!
  prepare.mockRestore()
  const plan = (s.raw.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(51) as { detail: string }[]).map((r) => r.detail)
  expect(plan.filter((d) => /\ba\b/.test(d))).toEqual([expect.stringMatching(/^SEARCH a USING INDEX sqlite_autoindex_item_acts_1 \(logical_item_id=\?\)/)])
})

// ---- the migration ------------------------------------------------------------------------------------

test('version 45: what pages said is taken over once, with whether there are words', async () => {
  const s = await setup()
  const file = join(mkdtempSync(join(tmpdir(), 'rsc-')), 'x.db')
  const got = await s.read(JANE, { link: DEED }, { link: `${DEED}2`, title: 'My summer', text: 'I agree' }, { link: `${DEED}3`, text: mark('repost-of') }, { link: `${DEED}4`, text: 'x', reply: 'https://b.example/' })
  s.raw.exec(`DELETE FROM item_acts; DELETE FROM link_cards`)
  for (const id of got) {
    s.raw.prepare(`INSERT INTO link_cards (logical_item_id, state, queued_at, due_at, kind, asked, url, title, read_at) VALUES (?, 'shown', '1', '1', 'link', ?, ?, 'T', '1')`).run(id, DEED, X)
    s.raw.prepare(`INSERT INTO link_card_acts VALUES (?, 'like')`).run(id)
  }
  s.raw.pragma('user_version = 44')
  await s.raw.backup(file)
  const again = await createSqliteRepository(file)
  const rows = () => again.raw.prepare(`SELECT * FROM item_acts ORDER BY rowid`).all()
  const all = got.slice(0, 3).map((id, i) => ({ logical_item_id: id, does: 'like', about: X, about_key: 'garden.example/coast', words: i === 1 ? 1 : 0, by_feed: 0 }))
  expect(rows()).toEqual(expect.arrayContaining(all))
  expect(rows()).toHaveLength(3)
  again.raw.exec(`UPDATE item_acts SET does = 'repost', by_feed = 1`)
  again.raw.pragma('user_version = 44')
  again.raw.close()
  const third = await createSqliteRepository(file)
  expect(third.raw.prepare(`SELECT DISTINCT does FROM item_acts`).pluck().all()).toEqual(['repost'])
  third.raw.close()
})

// A database as version 44 left it, with one like that its page said; `break` changes it before.
async function upgraded(feed: string, sql: string, entry: Partial<Entry> = {}) {
  const s = await setup()
  const file = join(mkdtempSync(join(tmpdir(), 'rsc-')), 'x.db')
  const id = await s.one(feed, { link: DEED, ...entry })
  s.raw.exec(`DELETE FROM item_acts; DELETE FROM link_cards`)
  s.raw.prepare(`INSERT INTO link_cards (logical_item_id, state, queued_at, due_at, kind, asked, url, title, read_at) VALUES (?, 'shown', '1', '1', 'link', ?, ?, 'T', '1')`).run(id, DEED, X)
  s.raw.prepare(`INSERT INTO link_card_acts VALUES (?, 'like')`).run(id)
  s.raw.exec(sql)
  s.raw.pragma('user_version = 44')
  await s.raw.backup(file)
  const { raw } = await createSqliteRepository(file)
  const rows = raw.prepare(`SELECT does, about, words FROM item_acts`).all()
  raw.close()
  return rows
}

test('version 45: a link blog\'s entry about somebody\'s like is not taken over', async () => {
  expect(await upgraded('https://links.example/feed.xml', '')).toEqual([])
  expect(await upgraded(JANE, '', { enclosure: 'image/jpeg' })).toEqual([{ does: 'like', about: X, words: 1 }])
})

test.each([
  ['normalized_json', `UPDATE observation_versions_v2 SET normalized_json = '{bad'`],
  ['canonical_material', `UPDATE observation_versions_v2 SET canonical_material = CAST('{bad' AS BLOB)`],
  ['a content that is no string', `UPDATE observation_versions_v2 SET canonical_material = CAST('{"title":3,"content":5}' AS BLOB)`],
  ['no material', `UPDATE observation_versions_v2 SET canonical_material = CAST('null' AS BLOB)`],
  ['an address', `UPDATE link_cards SET url = 'httpfoo'`],
])('version 45: a row that is broken does not stop the start: %s', async (_n, sql) => {
  expect(await upgraded(JANE, sql)).toEqual([])
})
