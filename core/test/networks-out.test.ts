import { randomBytes } from 'node:crypto'
import { crc32, deflateSync } from 'node:zlib'
import { expect, test, vi } from 'vitest'
import { renderPostHtml } from '@rsc/render/src/render.ts'
import { createCards } from '../src/cards/cards.ts'
import { fitPicture, isReadable } from '../src/cards/draw.ts'
import type { PageAnswer } from '../src/domain/fetch-page.ts'
import { readPageCard } from '../src/domain/read-page.ts'
import { createLinkReader } from '../src/link-cards/worker.ts'
import { browserOf } from '../src/networks/keys.ts'
import { createOut } from '../src/networks/out.ts'
import { NetworkStore } from '../src/networks/store.ts'
import { feedItem, makeTestApp, PUB } from './approval-helper.ts'
import { bigPicture, smallPicture } from './picture-helper.ts'

const T = '2026-12-30T10:00:00.000Z'
const FERNS = 'https://garden.example/ferns'
const page = (image = '') => `<!doctype html><title>On ferns</title><meta property="og:title" content="On ferns"><meta property="og:description" content="They grow in the shade.">${image}`
const ALONE = { replyTo: null, answers: null }

async function setup() {
  const t = await makeTestApp()
  const raw = t.repo.raw
  const net = new NetworkStore(raw)
  const { user } = await t.me(await t.register('ann@x.test'))
  t.repo.people.stampApproved(user.id, T)
  const ann = (await t.repo.getUser(user.id))!
  const web: Record<string, string> = {}
  const fetchPage = vi.fn(async (url: string): Promise<PageAnswer> => (web[url] === undefined ? { kind: 'unreachable', why: 'no' } : { kind: 'page', html: web[url], url }))
  const loadPhoto = vi.fn(async (_url: string): Promise<Buffer | null> => null)
  const itemOf = (id: string) => t.store.snapshot((tx) => tx.projectItem(id, { localAccountId: null }))
  const out = createOut({
    raw, publicUrl: PUB, itemOf, copiesOf: (ids) => net.of(ids), loadPhoto,
    readLink: createLinkReader({ publicUrl: PUB, fetchPage, fetchJson: fetchPage, readCard: readPageCard }),
    cards: createCards({ loadPhoto }), siteName: async () => 'Our site',
  })
  type Over = Partial<Parameters<typeof t.store.createLocalPost>[0]>
  const publish = (content = 'hi', over: Over = {}) => t.store.createLocalPost({ author: ann, content, replyToId: null, now: T, publicUrl: PUB, ...over }).id
  const picture = (alt = '', jpeg = smallPicture) => ({ id: t.repo.pictures.add(ann.id, jpeg, 1e9, T)!, alt })
  const build = async (id: string, network: 'mastodon' | 'bluesky' = 'bluesky', textOnly = false) => (await out.build(id, network, out.answered(id, network), textOnly))?.post
  return { ...t, raw, net, ann, web, fetchPage, loadPhoto, itemOf, out, publish, picture, build }
}

test('a post goes out as it is shown, under its own address', async () => {
  const s = await setup()
  const id = s.publish('**Hi** there')
  expect(await s.build(id, 'mastodon')).toEqual({
    key: id, createdAt: T, url: `${PUB}/post/${id}`, html: renderPostHtml({ content: '**Hi** there', source: 'local' }), answers: null, replyTo: null, pictures: [], card: null,
  })
  expect(s.fetchPage).not.toHaveBeenCalled()
})

test('an event says when and where, and leads to its page', async () => {
  const s = await setup(), event = { start: '2099-01-23T10:00+01:00', end: null, place: 'Fish & Chips' }
  const id = s.publish('Bring boots, see https://garden.example/ferns', { title: 'Walk', event })
  const words = '<p><strong>Walk</strong></p><p>Friday 23 January 2099, 10:00 (UTC+01:00)<br>Fish &amp; Chips</p>'
  expect((await s.build(id, 'mastodon'))!.html).toBe(`${words}${renderPostHtml({ content: 'Bring boots, see https://garden.example/ferns', source: 'local' })}`)
  // Its own card, not that of a link in it.
  expect((await s.build(id))!.card).toMatchObject({ url: `${PUB}/post/${id}`, title: 'Walk' })
  // Beside pictures Bluesky shows no card.
  const pictured = s.publish('', { title: 'Walk', event, pictures: [s.picture()] })
  expect((await s.build(pictured))!.html).toBe(`${words}<p><a href="${PUB}/post/${pictured}">${PUB}/post/${pictured}</a></p>`)
  expect(s.out.textChangedSince(id, T)).toBe(false)
  const before = s.out.version(id)
  s.store.cancelEvent({ postId: id, now: '2026-12-30T11:00:00.000Z' })
  expect([s.out.textChangedSince(id, T), s.out.version(id)!.text === before!.text]).toEqual([true, false])
  expect((await s.build(id, 'mastodon'))!.html).toContain('<p>This event is cancelled.</p>')
})

test('nothing goes out of what is gone or not public', async () => {
  const s = await setup()
  const [gone, guests, hidden] = [s.publish(), s.publish(), s.publish()]
  s.store.deleteLocalPost({ postId: gone, actor: { kind: 'author' }, now: T })
  s.raw.prepare('UPDATE posts SET local_only = 1 WHERE id = ?').run(guests)
  expect([await s.build(gone), await s.build(guests), await s.build('nothing'), s.out.version(gone)]).toEqual([undefined, undefined, undefined, null])
  expect(s.out.version(hidden)).not.toBeNull()
  s.raw.prepare('UPDATE users SET approved_at = NULL WHERE id = ?').run(s.ann.id)
  expect([await s.build(hidden), s.out.version(hidden)]).toEqual([undefined, null])
})

test('the first four pictures go along, with their descriptions', async () => {
  const s = await setup()
  const id = s.publish('hi', { pictures: ['a', 'b', '', 'd', 'e'].map((alt) => s.picture(alt)) })
  for (const network of ['mastodon', 'bluesky'] as const) {
    const post = await s.build(id, network)
    expect(post!.pictures).toEqual(['a', 'b', '', 'd'].map((alt) => ({ jpeg: smallPicture, alt })))
    expect(post!.card).toBeNull()
  }
  expect(await s.build(id, 'bluesky', true)).toMatchObject({ pictures: [], card: null })
})

// Noise: the largest file a picture of its size can be.
async function noisy(side: number): Promise<Buffer> {
  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]), size = Buffer.alloc(4), sum = Buffer.alloc(4)
    size.writeUInt32BE(data.length)
    sum.writeUInt32BE(crc32(body))
    return Buffer.concat([size, body, sum])
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(side, 0); header.writeUInt32BE(side, 4); header[8] = 8; header[9] = 2 // 8-bit colour
  const rows = randomBytes((side * 3 + 1) * side)
  for (let y = 0; y < side; y++) rows[y * (side * 3 + 1)] = 0 // each row starts with its filter type
  return fitPicture(Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]))
}

test('a picture too large for Bluesky is drawn smaller; Mastodon gets it as it is', async () => {
  const s = await setup()
  const large = await noisy(1600)
  expect(large.length).toBeGreaterThan(2_000_000)
  const id = s.publish('hi', { pictures: [s.picture('noise', large)] })
  expect((await s.build(id, 'mastodon'))!.pictures[0].jpeg.equals(large)).toBe(true)
  const { jpeg, alt } = (await s.build(id))!.pictures[0]
  expect(alt).toBe('noise')
  expect(jpeg.length).toBeLessThanOrEqual(2_000_000)
  expect(await isReadable(jpeg)).toBe(true)
  expect((await fitPicture(large, 100_000)).length).toBeLessThanOrEqual(100_000)
}, 30_000)

test('the card is the first link of the post, read then and there, with its picture drawn anew', async () => {
  const s = await setup()
  s.web[FERNS] = page('<meta property="og:image" content="/fern.jpg">')
  const photo = await bigPicture(800, 400)
  s.loadPhoto.mockResolvedValueOnce(photo)
  const card = (await s.build(s.publish(`Read [this](${FERNS}#two) and https://other.example/`)))!.card!
  expect(card).toMatchObject({ url: `${FERNS}#two`, title: 'On ferns', description: 'They grow in the shade.' })
  expect(await isReadable(card.picture!)).toBe(true)
  expect(card.picture!.equals(photo)).toBe(false)
  expect(s.loadPhoto.mock.calls).toEqual([['https://garden.example/fern.jpg']])
  // Without its picture it is still a card.
  expect((await s.build(s.publish(FERNS)))!.card).toMatchObject({ title: 'On ferns', picture: null })
})

test('a page that says nothing or does not answer gives no card', async () => {
  const s = await setup()
  s.web[FERNS] = '<!doctype html><p>Nothing.</p>'
  expect((await s.build(s.publish(FERNS)))!.card).toBeNull()
  expect((await s.build(s.publish('https://away.example/x')))!.card).toBeNull()
})

test('without a link the card is the RSC post, with the picture RSC draws', async () => {
  const s = await setup()
  const id = s.publish('Just words, and a [post here](https://rsc.test/post/1)')
  const card = (await s.build(id))!.card!
  expect(card).toMatchObject({ url: `${PUB}/post/${id}`, title: s.ann.displayName, description: 'Just words, and a post here' })
  expect(await isReadable(card.picture!)).toBe(true)
  expect(card.picture!.length).toBeLessThanOrEqual(1_000_000)
  // Letters the fonts do not have: words only.
  expect((await s.build(s.publish('こんにちは')))!.card).toMatchObject({ description: 'こんにちは', picture: null })
})

test('an answer to a page shows that page, and is put to it on the network', async () => {
  const s = await setup()
  s.web[FERNS] = page()
  const id = s.publish('No. See https://other.example/', { replyPage: { url: FERNS, cardId: null } })
  expect(s.out.answered(id, 'mastodon')).toEqual({ replyTo: FERNS, answers: FERNS })
  expect(await s.build(id)).toMatchObject({ replyTo: FERNS, answers: FERNS, card: { url: FERNS, title: 'On ferns' } })
})

test('a real reply on Bluesky does not show the post it answers as a card', async () => {
  const s = await setup()
  const theirs = 'https://bsky.app/profile/mia.example/post/3abc'
  s.web[theirs] = s.web[FERNS] = page()
  expect((await s.build(s.publish('Yes.', { replyPage: { url: theirs, cardId: null } })))!.card).toBeNull()
  expect((await s.build(s.publish(FERNS, { replyPage: { url: theirs, cardId: null } })))!.card).toMatchObject({ url: FERNS })
  expect(s.fetchPage.mock.calls).toEqual([[FERNS]])
})

test('a reply to a post here answers its copy on the same network, and has a card only for its own link', async () => {
  const s = await setup()
  s.web[FERNS] = page()
  const unlock = randomBytes(32).toString('base64url')
  s.net.put(unlock, { memberId: s.ann.id, network: 'mastodon', accountId: '1', address: 'ann@m.example', server: 'https://m.example', limit: 500 }, { token: 't' })
  const parent = s.publish('The first'), copy = 'https://m.example/@ann/7'
  s.net.begin({ postId: parent, memberId: s.ann.id, browser: browserOf(unlock, s.ann.id), form: 'f', networks: ['mastodon'], ...ALONE })
  const reply = s.publish('The second', { replyToId: parent })
  expect(s.out.answered(reply, 'mastodon')).toEqual({ replyTo: null, answers: `${PUB}/post/${parent}` }) // not sent yet
  s.net.claim(parent, s.net.openSession(s.ann.id, 'mastodon', unlock)!.link)
  s.net.settle(parent, 'mastodon', { ok: { remoteId: '7', url: copy } })
  expect(s.out.answered(reply, 'mastodon')).toEqual({ replyTo: copy, answers: `${PUB}/post/${parent}` })
  expect(s.out.answered(reply, 'bluesky')).toEqual({ replyTo: null, answers: `${PUB}/post/${parent}` })
  expect((await s.build(reply))!.card).toBeNull()
  expect((await s.build(s.publish(`See ${FERNS}`, { replyToId: parent })))!.card).toMatchObject({ url: FERNS })
})

test('a reply to an answer that came back is a real reply to it there, and only there', async () => {
  const s = await setup()
  const parent = s.publish('The first'), reply = s.publish('The second', { replyToId: parent })
  const theirs = 'https://bsky.app/profile/did:plc:mia/post/3abc'
  s.raw.prepare(`INSERT INTO network_answers (id, post_id, network, kind, remote_id, person, name, handle, profile, text, url, published_at, state, changed_at)
    VALUES ('a', ?, 'bluesky', 'answer', 'at://x', 'did:plc:mia', 'Mia', 'mia.example', 'https://bsky.app/profile/did:plc:mia', 'Hi', ?, ?, 'shown', ?)`).run(parent, theirs, T, T)
  s.raw.prepare(`INSERT INTO network_replies (post_id, answer) VALUES (?, 'a')`).run(reply)
  expect(s.out.answered(reply, 'bluesky')).toEqual({ replyTo: theirs, answers: `${PUB}/post/${parent}` })
  expect(s.out.answered(reply, 'mastodon')).toEqual({ replyTo: null, answers: `${PUB}/post/${parent}` })
})

test('what was noted at the start is used, whatever a copy says now', async () => {
  const s = await setup()
  const made = await s.out.build(s.publish(), 'mastodon', { replyTo: 'https://m.example/@mia/1', answers: FERNS }, false)
  expect(made!.post).toMatchObject({ replyTo: 'https://m.example/@mia/1', answers: FERNS })
})

test('a quote tells what it quotes, by the card on Bluesky, and is no reply there; a post here is told by itself', async () => {
  const s = await setup()
  s.web['https://garden.example/ferns'] = page()
  const far = await feedItem(s, 'https://garden.example/feed.xml', FERNS), near = s.publish('Mine, *once*')
  const quote = (content: string, about: string, pictures?: ReturnType<typeof s.picture>[]) => s.store.createAct({ author: s.ann, act: { does: 'quote', about }, content, pictures, now: T })!.id
  const id = quote('Yes. See https://other.example/', FERNS)
  expect(s.itemOf(id)!.act!.item!.id).toBe(far)
  expect(s.out.answered(id, 'mastodon')).toEqual({ replyTo: null, answers: FERNS })
  expect(await s.build(id, 'mastodon')).toMatchObject({ quotes: true, replyTo: null, answers: FERNS, card: null })
  expect(await s.build(id)).toMatchObject({ quotes: true, answers: FERNS, card: { url: FERNS, title: 'On ferns' } })
  expect(await s.build(quote('Yes', FERNS, [s.picture('a')]))).toMatchObject({ answers: FERNS, card: null, pictures: [{ alt: 'a' }] })

  s.fetchPage.mockClear()
  const here = `${PUB}/post/${near}`
  expect(await s.build(quote('Still true', here))).toMatchObject({ answers: here, card: { url: here, title: s.ann.displayName, description: 'Mine, once', picture: expect.any(Buffer) } })
  expect(s.fetchPage).not.toHaveBeenCalled()

  // Hidden since: neither its words nor its address go out any more.
  s.raw.prepare(`UPDATE logical_items_v2 SET hidden_at = '1' WHERE id = ?`).run(far)
  expect((await s.out.build(id, 'bluesky', { replyTo: null, answers: FERNS }, false))!.post).toMatchObject({ answers: null, card: null })
})

test('a version changes with the text and with the pictures', async () => {
  const s = await setup()
  const id = s.publish()
  const edit = (content: string, now: string, pictures?: { id: string; alt: string }[]) => s.store.editLocalPost({ postId: id, authorId: s.ann.id, content, now, pictures })
  const first = s.out.version(id)!
  expect(first.edited).toBe(false)
  const p = s.picture('a')
  edit('hi', '2026-12-30T10:01:00.000Z', [p])
  const second = s.out.version(id)!
  expect([second.text === first.text, second.pictures === first.pictures, second.edited]).toEqual([true, false, true])
  expect(s.out.textChangedSince(id, T)).toBe(false)
  edit('ho', '2026-12-30T10:02:00.000Z', [{ ...p, alt: 'b' }])
  const third = s.out.version(id)!
  expect([third.text === second.text, third.pictures === second.pictures]).toEqual([false, false])
  expect([s.out.textChangedSince(id, T), s.out.textChangedSince(id, '2026-12-30T10:03:00.000Z')]).toEqual([true, false])
})
