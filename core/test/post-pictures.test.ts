import { test, expect } from 'vitest'
import { fitPicture, isReadable } from '../src/cards/draw.ts'
import { createAcquisition, parseCandidates } from '../src/logical/acquisition.ts'
import { drainReconciliation } from '../src/logical/reconcile.ts'
import { makeTestApp, PUB } from './approval-helper.ts'
import { bigPicture, smallPicture } from './picture-helper.ts'

async function setup() {
  const a = await makeTestApp()
  await a.repo.setSetting('approval', 'off')
  const { raw } = a.repo
  const upload = async (cookie: string, bytes: Buffer | string = smallPicture) => {
    const res = await a.app.request('/me/pictures', { method: 'POST', headers: { cookie, 'content-type': 'application/octet-stream' }, body: typeof bytes === 'string' ? bytes : new Uint8Array(bytes) })
    return { status: res.status, body: (await res.json()) as { id: string; error?: string } }
  }
  const member = async (name: string) => {
    const cookie = await a.register(`${name}@x.test`)
    const { user } = await a.me(cookie)
    return { cookie, user, up: async (b?: Buffer | string) => (await upload(cookie, b)).body.id }
  }
  const post = async (cookie: string, body: object) => {
    const res = await a.send('POST', '/posts', cookie, { content: 'hi', ...body })
    return { status: res.status, body: await res.json() }
  }
  const see = async (id: string) => (await a.app.request(`/pictures/${id}`)).status
  const ids = () => raw.prepare('SELECT id FROM post_pictures ORDER BY id').pluck().all()
  const shown = (id: string) => a.store.snapshot((tx) => tx.projectItem(id, { localAccountId: null, activeSourceIds: [] }))!.enclosures
  return { ...a, raw, upload, member, post, see, ids, shown }
}

test('a picture is made smaller, keeps its shape, and loses what else was in the file', async () => {
  const jpeg = await fitPicture(await bigPicture(2400, 1200))
  expect(jpeg.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]))
  expect(await sizeOf(jpeg)).toEqual([1600, 800])
  expect(await sizeOf(await fitPicture(await bigPicture(300, 500)))).toEqual([300, 500])
  expect(jpeg.includes('Exif')).toBe(false)
})
// The size in a JPEG's frame header.
async function sizeOf(b: Buffer): Promise<number[]> {
  expect(await isReadable(b)).toBe(true)
  for (let i = 2; i < b.length; i += 2 + b.readUInt16BE(i + 2)) if (b[i + 1] >= 0xc0 && b[i + 1] <= 0xc2) return [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)]
  throw new Error('no size')
}

test('a post carries its pictures in order, with their descriptions, for everybody', async () => {
  const s = await setup()
  const ann = await s.member('ann')
  const [a, b] = [await ann.up(), await ann.up()]
  expect(await s.see(a)).toBe(404) // not in a post yet
  const { status, body } = await s.post(ann.cookie, { pictures: [{ id: b, alt: ' Two "hills" <& sky ' }, { id: a, alt: '' }] })
  expect(status).toBe(201)
  expect(s.shown(body.post.id)).toMatchObject([
    { url: `${PUB}/pictures/${b}.jpg`, mimeType: 'image/jpeg', title: 'Two "hills" <& sky' }, { url: `${PUB}/pictures/${a}.jpg`, title: null },
  ])
  const res = await s.app.request(`/pictures/${a}`)
  expect([res.status, res.headers.get('content-type'), res.headers.get('x-content-type-options')]).toEqual([200, 'image/jpeg', 'nosniff'])
})

test('the feeds carry them: in the HTML with the description, and attached', async () => {
  const s = await setup()
  const ann = await s.member('ann')
  const id = await ann.up()
  await s.post(ann.cookie, { pictures: [{ id, alt: 'Two "hills" <& sky' }] })
  const url = `${PUB}/pictures/${id}.jpg`
  for (const path of [`/users/${ann.user.handle}/feed.xml`, '/users/rss.xml']) {
    const xml = await (await s.app.request(path)).text()
    expect(xml).toContain(`<img src="${url}" alt="Two &quot;hills&quot; &lt;&amp; sky">`)
    expect(xml).toMatch(new RegExp(`<enclosure url="${url}" length="\\d+" type="image/jpeg"/>`))
    expect(xml).toMatch(/<source:markdown>(<!\[CDATA\[)?hi(\]\]>)?<\/source:markdown>/)
  }
  const json = (await (await s.app.request(`/users/${ann.user.handle}/feed.json`)).json()).items[0]
  expect(json.content_html).toContain(url)
  expect(json.attachments).toMatchObject([{ url, mime_type: 'image/jpeg', title: 'Two "hills" <& sky' }])
})

test('another RSC site shows the picture once, with its description', async () => {
  const s = await setup(), peer = await setup()
  const ann = await s.member('ann')
  const id = await ann.up()
  await s.post(ann.cookie, { pictures: [{ id, alt: 'Two "hills" & sky' }] })
  const xml = await (await s.app.request(`/users/${ann.user.handle}/feed.xml`)).text()
  const url = `${PUB}/pictures/${id}.jpg`
  // The second feed is no RSC site: its text is the HTML, which has the picture already.
  const feeds: Record<string, string> = { 'https://rsc.test/f': xml, 'https://other.test/f': xml.replace(/<source:markdown>[\s\S]*?<\/source:markdown>/g, '').replaceAll('/post/', '/p2/') }
  for (const [feed, body] of Object.entries(feeds)) {
    peer.raw.prepare(`INSERT INTO remote_sources_v2 (id, canonical_url, attribution_mode, operation, governance, provenance, created_at) VALUES (?, ?, 'single_publisher', 'enabled', 'allowed', 'user_subscription', '2026')`).run(feed, feed)
    await createAcquisition({ db: peer.db, lookupFn: async () => [{ address: '93.184.216.34' }], fetchFn: (async () => new Response(body)) as unknown as typeof fetch }).acquireSource(feed, { kind: 'scheduled' }, undefined)
  }
  drainReconciliation({ store: peer.store, now: () => new Date().toISOString() })
  const { timeline } = peer.store.snapshot((tx) => tx.projectTimeline({ lens: { kind: 'public' }, before: null, limit: 9, viewer: { localAccountId: null, activeSourceIds: [] } }))
  const of = (md: boolean) => timeline.find((i) => (i.contentMarkdown !== null) === md)!.enclosures
  expect(of(true)).toMatchObject([{ url, title: 'Two "hills" & sky' }])
  expect(of(false)).toEqual([])
})

test('what is no picture, too large or too much is refused', async () => {
  const s = await setup()
  const ann = await s.member('ann')
  expect(await s.upload(ann.cookie, '<svg xmlns="http://www.w3.org/2000/svg"/>')).toMatchObject({ status: 400 })
  expect(await s.upload(ann.cookie, '')).toMatchObject({ status: 400 })
  await s.repo.setSetting('picture_max_mb', '1')
  expect(await s.upload(ann.cookie, Buffer.concat([smallPicture, Buffer.alloc(1024 * 1024)]))).toMatchObject({ status: 413 })
  await s.repo.setSetting('picture_space_mb', '1')
  s.raw.prepare(`INSERT INTO post_pictures (id, author_id, size, created_at, jpeg) VALUES ('big', ?, 1048576, '2026', x'00')`).run(ann.user.id)
  expect(await s.upload(ann.cookie)).toMatchObject({ status: 409 })
  await s.repo.setSetting('pictures_per_post', '0')
  expect(await s.upload(ann.cookie)).toMatchObject({ status: 403 })
})

test('guests have no pictures until they have an account', async () => {
  const s = await setup()
  const guest = await s.guest()
  expect((await s.upload(guest)).status).toBe(403)
  expect((await s.post(guest, { pictures: [{ id: 'x', alt: '' }] })).status).toBe(403)
  expect((await s.app.request('/me/pictures', { method: 'POST', body: 'x' })).status).toBe(401)
})

test('only your own unused pictures, and no more than the limit', async () => {
  const s = await setup()
  const ann = await s.member('ann'), bob = await s.member('bob')
  const id = await ann.up()
  expect((await s.post(bob.cookie, { pictures: [{ id, alt: '' }] })).status).toBe(400)
  expect((await s.post(ann.cookie, { pictures: [{ id, alt: '' }, { id, alt: '' }] })).status).toBe(400)
  expect((await s.post(ann.cookie, { pictures: Array.from({ length: 5 }, (_, i) => ({ id: `${i}`, alt: '' })) })).status).toBe(400)
  expect((await s.post(ann.cookie, { pictures: [{ id, alt: 'x'.repeat(1001) }] })).status).toBe(400)
  expect(s.raw.prepare('SELECT count(*) FROM posts').pluck().get()).toBe(0)
  expect((await s.post(ann.cookie, { pictures: [{ id, alt: '' }] })).status).toBe(201)
  expect((await s.post(ann.cookie, { pictures: [{ id, alt: '' }] })).status).toBe(400) // in use
})

test('an edit takes pictures out, adds some and changes words; without a list nothing changes', async () => {
  const s = await setup()
  const ann = await s.member('ann')
  const [a, b, c] = [await ann.up(), await ann.up(), await ann.up()]
  const { id } = (await s.post(ann.cookie, { pictures: [{ id: a, alt: 'a' }, { id: b, alt: 'b' }] })).body.post
  const edit = async (body: object) => (await s.send('PATCH', `/posts/${id}`, ann.cookie, { content: 'hi', ...body })).status
  expect(await edit({ content: 'hi there' })).toBe(200)
  expect(s.shown(id).map((e) => e.title)).toEqual(['a', 'b'])
  const before = s.store.snapshot((tx) => tx.projectItem(id, { localAccountId: null, activeSourceIds: [] }))!.updatedAt
  await new Promise((r) => setTimeout(r, 3))
  expect(await edit({ content: 'hi there', pictures: [{ id: c, alt: 'c' }, { id: b, alt: 'new' }] })).toBe(200)
  expect(s.shown(id).map((e) => e.title)).toEqual(['c', 'new'])
  expect(s.store.snapshot((tx) => tx.projectItem(id, { localAccountId: null, activeSourceIds: [] }))!.updatedAt).not.toBe(before)
  expect(s.ids()).toEqual([b, c].sort())
  expect(await s.see(a)).toBe(404)
  const bob = await s.member('bob')
  expect(await edit({ pictures: [{ id: await bob.up(), alt: '' }] })).toBe(400)
  expect(s.shown(id)).toHaveLength(2)
})

test('pictures go with the post, the account, or a day after an upload that no post used', async () => {
  const s = await setup()
  const ann = await s.member('ann')
  const { id } = (await s.post(ann.cookie, { pictures: [{ id: await ann.up(), alt: '' }] })).body.post
  const loose = await ann.up()
  await s.send('DELETE', `/posts/${id}`, ann.cookie)
  expect(s.ids()).toEqual([loose])
  s.repo.pictures.sweep(new Date(Date.now() + 23 * 3600_000).toISOString())
  expect(s.ids()).toEqual([loose])
  s.repo.pictures.sweep(new Date(Date.now() + 25 * 3600_000).toISOString())
  expect(s.ids()).toEqual([])
  await s.post(ann.cookie, { pictures: [{ id: await ann.up(), alt: '' }] })
  await s.service.deleteLocalAccount(ann.user.handle)
  expect(s.ids()).toEqual([])
})

test('pictures of somebody who waits are for them and the admin only, and published when approved', async () => {
  const s = await setup()
  await s.repo.setSetting('approval', 'on')
  const eve = await s.member('eve')
  const id = await eve.up()
  expect((await s.post(eve.cookie, { pictures: [{ id, alt: 'mine' }] })).status).toBe(202)
  expect(await s.see(id)).toBe(404)
  const held = (await (await s.send('GET', '/me/held-posts', eve.cookie)).json()).posts[0]
  expect(held.pictures).toEqual([{ id, alt: 'mine' }])
  const bob = await s.member('bob'), boss = await s.admin()
  const heldJpeg = async (cookie: string) => (await s.app.request(`/me/held-pictures/${id}`, { headers: { cookie } })).status
  expect([await heldJpeg(eve.cookie), await heldJpeg(boss), await heldJpeg(bob.cookie)]).toEqual([200, 200, 404])
  s.repo.pictures.sweep(new Date(Date.now() + 99 * 3600_000).toISOString())
  const [entry] = s.repo.people.listReview({ limit: 9, registeredOnly: true }).items
  expect(entry.posts[0].pictures).toHaveLength(1)
  expect(s.repo.people.approve({ userId: eve.user.id, handle: eve.user.handle, displayName: eve.user.displayName, postIds: [held.id], profileUpdatedAt: null, now: new Date().toISOString(), publicUrl: PUB })).toMatchObject({ published: 1 })
  expect(await s.see(id)).toBe(200)
})

test('a waiting post that is taken back takes its pictures along', async () => {
  const s = await setup()
  await s.repo.setSetting('approval', 'on')
  const eve = await s.member('eve')
  await s.post(eve.cookie, { pictures: [{ id: await eve.up(), alt: '' }] })
  const [held] = (await (await s.send('GET', '/me/held-posts', eve.cookie)).json()).posts
  await s.send('DELETE', `/me/held-posts/${held.id}`, eve.cookie)
  expect(s.ids()).toEqual([])
})

test('the admin settings: read, changed, and only within their range', async () => {
  const s = await setup()
  const boss = await s.admin()
  const now = await (await s.send('GET', '/admin/settings', boss)).json()
  expect(now).toMatchObject({ picturesPerPost: 4, pictureMaxMb: 10, pictureSpaceMb: 200 })
  const patch = async (over: object) => (await s.send('PATCH', '/admin/settings', boss, { maxSubsPerUser: 500, maxRemoteItemsPerSource: 0, maxRemoteItemAgeDays: 0, feedItemLimit: 50, ...over })).status
  expect(await patch({ picturesPerPost: 2, pictureMaxMb: 3, pictureSpaceMb: 50 })).toBe(200)
  expect(await (await s.send('GET', '/admin/settings', boss)).json()).toMatchObject({ picturesPerPost: 2, pictureMaxMb: 3, pictureSpaceMb: 50 })
  for (const bad of [{ picturesPerPost: 11 }, { pictureMaxMb: 11 }, { pictureMaxMb: 0 }, { pictureSpaceMb: 0 }, { picturesPerPost: 1.5 }]) expect(await patch(bad)).toBe(400)
  const ann = await s.member('ann')
  expect((await s.me(ann.cookie) as unknown as { pictures: object }).pictures).toEqual({ perPost: 2, maxMb: 3 })
  expect((await s.me(await s.guest()) as unknown as { pictures: object }).pictures).toBeNull()
})

test('an enclosure stays unless the picture itself is in the text', async () => {
  const s = await setup()
  const item = (n: number, description: string, url: string, type: string) => `<item><guid>https://pod.test/${n}</guid><description><![CDATA[${description}]]></description><enclosure url="${url}" length="1" type="${type}"/></item>`
  const xml = `<rss version="2.0"><channel><title>P</title>
    ${item(1, 'Notes. <a href="https://pod.test/1.mp3">Download</a>', 'https://pod.test/1.mp3', 'audio/mpeg')}
    ${item(2, 'See <a href="https://pod.test/2.jpg">the photo</a>', 'https://pod.test/2.jpg', 'image/jpeg')}
    ${item(3, "Here: <img alt='x' src='https://pod.test/3.jpg?a=1&amp;b=2'>", 'https://pod.test/3.jpg?a=1&amp;b=2', 'image/jpeg')}</channel></rss>`
  s.raw.prepare(`INSERT INTO remote_sources_v2 (id, canonical_url, attribution_mode, operation, governance, provenance, created_at) VALUES ('f', 'https://pod.test/f', 'single_publisher', 'enabled', 'allowed', 'user_subscription', '2026')`).run()
  await createAcquisition({ db: s.db, lookupFn: async () => [{ address: '93.184.216.34' }], fetchFn: (async () => new Response(xml)) as unknown as typeof fetch }).acquireSource('f', { kind: 'scheduled' }, undefined)
  drainReconciliation({ store: s.store, now: () => new Date().toISOString() })
  const { timeline } = s.store.snapshot((tx) => tx.projectTimeline({ lens: { kind: 'public' }, before: null, limit: 9, viewer: { localAccountId: null, activeSourceIds: [] } }))
  expect(Object.fromEntries(timeline.map((i) => [i.originGuid, i.enclosures.length]))).toEqual({ 'https://pod.test/1': 1, 'https://pod.test/2': 1, 'https://pod.test/3': 0 })
})

test('a feed made of broken picture tags does not hold core up', async () => {
  const xml = `<rss version="2.0"><channel><title>P</title><item><guid>1</guid><description><![CDATA[${'<img '.repeat(200_000)}]]></description>${'<enclosure url="https://a.test/1.jpg" length="1" type="image/jpeg"/>'.repeat(32)}</item></channel></rss>`
  const start = performance.now()
  await parseCandidates(xml)
  expect(performance.now() - start).toBeLessThan(1500)
})

test('an edit cannot go over the limit, except with what the post has', async () => {
  const s = await setup()
  const ann = await s.member('ann')
  const ids = [await ann.up(), await ann.up(), await ann.up()]
  const refs = (list: string[]) => ({ pictures: list.map((id) => ({ id, alt: '' })) })
  const { id } = (await s.post(ann.cookie, refs(ids.slice(0, 2)))).body.post
  const edit = async (list: string[]) => (await s.send('PATCH', `/posts/${id}`, ann.cookie, { content: 'hi', ...refs(list) })).status
  await s.repo.setSetting('pictures_per_post', '1')
  expect(await edit(ids)).toBe(400)
  expect(await edit([ids[1], ids[0]])).toBe(200)
  await s.repo.setSetting('pictures_per_post', '0')
  expect(await edit([ids[0]])).toBe(200)
  expect((await s.me(ann.cookie) as unknown as { pictures: object }).pictures).toEqual({ perPost: 0, maxMb: 10 })
})
