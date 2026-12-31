// The types of posts that are made here (plan 2026-12-31-own-site, "New, type first").
import { expect, test } from 'vitest'
import { makeTestApp, PUB } from './approval-helper.ts'
import { smallPicture } from './picture-helper.ts'

const PAGE = 'https://far.example/maps'

async function setup() {
  const t = await makeTestApp({ web: { [PAGE]: '<html><head><title>Maps</title><meta property="og:title" content="Forty maps"></head><body><p>Maps.</p></body></html>' } })
  const member = async (name: string, approved = true) => {
    const cookie = await t.register(`${name}@x.test`), { user } = await t.me(cookie)
    if (approved) t.repo.people.stampApproved(user.id, new Date().toISOString())
    return { ...user, cookie }
  }
  const ann = await member('ann')
  const post = async (body: object, who: { cookie: string } = ann) => { const res = await t.send('POST', '/posts', who.cookie, body); return { status: res.status, body: await res.json() as any } }
  const act = async (body: object, who: { cookie: string } = ann) => { const res = await t.send('POST', '/acts', who.cookie, body); return { status: res.status, body: await res.json() as any } }
  const item = (id: string) => t.store.snapshot((tx) => tx.projectItem(id, { localAccountId: null }))
  // As a reading of the page leaves it.
  const card = (who: { id: string } = ann) => t.service.pageCards.add(who.id, { asked: PAGE, url: PAGE, title: 'Forty maps', summary: null, author: null, authorPhoto: null, picture: null }, new Date().toISOString()).id
  const picture = async () => {
    const res = await t.app.request('/me/pictures', { method: 'POST', headers: { cookie: ann.cookie, origin: 'http://web.test', 'content-type': 'application/octet-stream' }, body: new Uint8Array(smallPicture) })
    return (await res.json() as { id: string }).id
  }
  const feed = async () => (await t.app.request(`/users/${ann.handle}/feed.xml`)).text()
  return { ...t, member, ann, post, act, item, card, picture, feed }
}

test('an article has a title, here and in the feed; an edit changes it and can leave it as it is', async () => {
  const s = await setup()
  const { status, body } = await s.post({ title: '  Forty\n maps ', content: 'I walked them.' }), id = body.post.id
  expect(status).toBe(201)
  expect(s.item(id)).toMatchObject({ title: 'Forty maps', content: 'I walked them.', postKind: 'article', titleIsText: false })
  expect(await s.feed()).toContain('<title>Forty maps</title>')
  const edit = async (b: object) => (await s.send('PATCH', `/posts/${id}`, s.ann.cookie, b)).status
  expect(await edit({ content: 'I walked half.' })).toBe(200)
  expect(s.item(id)).toMatchObject({ title: 'Forty maps', content: 'I walked half.' })
  expect(await edit({ title: 'Twenty maps', content: 'I walked half.' })).toBe(200)
  expect(s.item(id)).toMatchObject({ title: 'Twenty maps', updatedAt: expect.any(String) })
  expect(s.repo.raw.prepare('SELECT title, content FROM post_revisions ORDER BY rowid').all()).toEqual([{ title: 'Forty maps', content: 'I walked them.' }, { title: 'Forty maps', content: 'I walked half.' }])
  for (const b of [{ title: ' ', content: 'x' }, { title: 5, content: 'x' }, { content: '' }]) expect(await edit(b), JSON.stringify(b)).toBe(400)
  const note = (await s.post({ content: 'a note' })).body.post.id
  expect((await s.send('PATCH', `/posts/${note}`, s.ann.cookie, { title: 'No', content: 'a note' })).status).toBe(400)
})

test('what an article cannot be', async () => {
  const s = await setup(), note = (await s.post({ content: 'x' })).body.post.id
  for (const b of [{ title: '', content: 'x' }, { title: 'x'.repeat(1001), content: 'x' }, { title: 'T', content: '' }, { title: 'T', content: ' ' }, { title: 'T', content: 'x', inReplyTo: note }, { title: 'T', content: 'x', quote: note }, { title: 'T', content: 'x', act: { does: 'like', post: note } }]) {
    expect((await s.post(b)).status, JSON.stringify(b)).toBe(400)
  }
})

test('a photo needs no words, everything else does', async () => {
  const s = await setup(), id = await s.picture()
  const { status, body } = await s.post({ content: '', pictures: [{ id, alt: 'A fern' }] })
  expect(status).toBe(201)
  expect(s.item(body.post.id)).toMatchObject({ content: '', postKind: 'photo' })
  expect(await s.feed()).toContain(`/pictures/${id}.jpg`)
  // Its words can come later and go again, its last picture cannot go while it has none.
  const edit = async (b: object) => (await s.send('PATCH', `/posts/${body.post.id}`, s.ann.cookie, b)).status
  expect([await edit({ content: 'hi' }), await edit({ content: '' }), await edit({ content: '', pictures: [] })]).toEqual([200, 200, 400])
  expect(s.item(body.post.id)!.enclosures).toHaveLength(1)
  for (const b of [{ content: '' }, {}, { content: '', pictures: [] }]) expect((await s.post(b)).status).toBe(400)
})

test('any page can be liked, reposted, bookmarked and quoted, by the card core made of it', async () => {
  const s = await setup(), card = s.card()
  for (const does of ['like', 'repost', 'bookmark'] as const) {
    const { status, body } = await s.act({ does, card })
    expect(status).toBe(201)
    expect(s.item(body.id)).toMatchObject({ postKind: does, act: { does, url: PAGE, words: false, item: null } })
    expect(await s.act({ does, card })).toEqual({ status: 200, body: { id: body.id } })
  }
  const quote = await s.post({ content: 'Look', act: { does: 'quote', card } })
  expect(s.item(quote.body.post.id)).toMatchObject({ postKind: 'quote', act: { url: PAGE, words: true } })
  // The card of another member, an address of this site, none at all.
  const bob = await s.member('bob')
  expect((await s.act({ does: 'like', card }, bob)).status).toBe(409)
  expect((await s.act({ does: 'like', url: 'https://far.example/not-readable' }, bob)).status).toBe(201)
  for (const b of [{ does: 'like', url: `${PUB}/post/x` }, { does: 'like', url: 'javascript:alert(1)' }, { does: 'like' }, { does: 'quote', card }, { does: 'reply', card }]) expect((await s.act(b)).status, JSON.stringify(b)).toBe(400)
})

test('a bookmark with words is a post like others: public, edited, and not deleted by one press', async () => {
  const s = await setup(), far = (await s.post({ content: 'a post' })).body.post.id
  const { status, body } = await s.post({ content: 'For the *walk*.', act: { does: 'bookmark', post: far } }), id = body.post.id
  expect(status).toBe(201)
  expect(s.item(id)).toMatchObject({ postKind: 'bookmark', content: 'For the *walk*.', act: { does: 'bookmark', words: true, item: { id: far } } })
  const local = (await (await s.app.request('/timeline?origin=local')).json() as any).timeline.map((x: any) => x.id)
  expect(local).toContain(id)
  const numbers = async () => ((await (await s.send('POST', '/numbers', s.ann.cookie, { posts: [far] })).json()) as any).numbers[far]
  expect(await numbers()).toMatchObject({ mine: { bookmark: id }, written: ['bookmark'] })
  // One for each address: the words of a second one are not taken, and not lost.
  expect(await s.post({ content: 'again', act: { does: 'bookmark', post: far } })).toEqual({ status: 409, body: { error: 'done before', code: 'had', id } })
  expect((await s.send('PATCH', `/posts/${id}`, s.ann.cookie, { content: 'For May.' })).status).toBe(200)
  expect((await s.send('PATCH', `/posts/${id}`, s.ann.cookie, { content: '' })).status).toBe(400)
  for (const b of [{ content: ' ', act: { does: 'like', post: far } }, { content: 'x', act: { does: 'like', post: far }, inReplyTo: far }, { content: 'x', act: { does: 'like', post: far }, quote: far }, { content: 'x', act: 5 }]) expect((await s.post(b)).status, JSON.stringify(b)).toBe(400)
  expect((await s.post({ content: 'x', act: { does: 'like', post: 'gone' } })).status).toBe(404)
})

test('somebody who waits for approval: the title waits too, acts are refused', async () => {
  const s = await setup(), eve = await s.member('eve', false)
  expect((await s.post({ title: 'First', content: 'words' }, eve)).status).toBe(202)
  expect(s.repo.people.listHeld(eve.id)).toMatchObject([{ title: 'First', content: 'words' }])
  expect((await s.post({ content: 'x', act: { does: 'like', url: PAGE } }, eve)).status).toBe(403)
  const { updatedAt } = s.service.profiles.get(eve.id)
  expect(s.repo.people.approve({ userId: eve.id, handle: eve.handle, displayName: eve.displayName, postIds: s.repo.people.listHeld(eve.id).map((h) => h.id), profileUpdatedAt: updatedAt, now: new Date().toISOString(), publicUrl: PUB })).toMatchObject({ kind: 'approved', published: 1 })
  expect(s.repo.raw.prepare(`SELECT title FROM posts WHERE author_id = ?`).pluck().get(eve.id)).toBe('First')
})

test('words for one that was made by a press are added to it', async () => {
  const s = await setup(), far = (await s.post({ content: 'a post' })).body.post.id, { body: { id } } = await s.act({ does: 'like', post: far })
  expect(await s.post({ content: 'Ferns!', act: { does: 'like', post: far } })).toMatchObject({ status: 200, body: { post: { id, content: 'Ferns!' } } })
  expect(s.item(id)).toMatchObject({ content: 'Ferns!', act: { does: 'like', words: true }, updatedAt: expect.any(String) })
  expect((await (await s.app.request('/timeline?origin=local')).json() as any).timeline.map((x: any) => x.id)).toContain(id)
  expect((await s.post({ content: 'more', act: { does: 'like', post: far } })).status).toBe(409)
})

test('a press on a page elsewhere counts as a post, on a post here it does not', async () => {
  const s = await setup(), far = (await s.post({ content: 'a post' })).body.post.id
  for (let i = 0; i < 29; i++) expect((await s.act({ does: 'like', url: `https://far.example/${i}` })).status).toBe(201)
  expect((await s.act({ does: 'like', url: 'https://far.example/30' })).status).toBe(429)
  expect((await s.act({ does: 'like', post: far })).status).toBe(201)
})
