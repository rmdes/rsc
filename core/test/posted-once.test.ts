// core/test/posted-once.test.ts
import { describe, expect, test, vi } from 'vitest'
import { isTaken } from '../src/logical/once.ts'
import { makeTestApp } from './approval-helper.ts'
import { smallPicture } from './picture-helper.ts'

const KEY = '0b9f2f0e-7d4e-4a55-9a0e-0d3a5b1f6c11', OTHER = '5f2f7a34-52c5-4b53-8f0c-2f3a0a8e9d22'
async function setup() {
  const t = await makeTestApp()
  const ann = await t.admin()
  const post = async (body: object, cookie = ann) => {
    const res = await t.send('POST', '/posts', cookie, body)
    return { status: res.status, body: (await res.json()) as { post?: { id: string } | null; before?: true; held?: boolean; code?: string } }
  }
  const count = () => t.repo.raw.prepare(`SELECT count(*) FROM posts WHERE source = 'local'`).pluck().get() as number
  const known = async (key: string, cookie = ann) => (await t.send('GET', `/me/posted/${key}`, cookie)).json()
  return { ...t, ann, post, count, known }
}

describe('a number is for one post', () => {
  test('the same number again gives the first post and makes none', async () => {
    const t = await setup()
    expect(await t.known(KEY)).toEqual({ known: false })
    const first = await t.post({ content: 'hello', once: KEY })
    expect(first.status).toBe(201)
    const again = await t.post({ content: 'hello', once: KEY })
    expect([again.status, again.body]).toEqual([200, { before: true, post: { id: first.body.post!.id }, held: false }])
    expect(t.count()).toBe(1)
    expect(await t.known(KEY)).toEqual({ known: true, id: first.body.post!.id })
  })
  test('two at the same moment', async () => {
    const t = await setup()
    const both = await Promise.all([t.post({ content: 'x', once: KEY }), t.post({ content: 'x', once: KEY })])
    expect(both.map((r) => r.status).sort()).toEqual([200, 201])
    expect(t.count()).toBe(1)
  })
  test('the second of two that are saved at once is told so, and nothing of it stays', async () => {
    const t = await setup()
    const author = (await t.repo.getUser((await t.me(t.ann)).user.id))!
    await t.service.submitPost(author, { content: 'x', once: KEY })
    const err = await t.service.submitPost(author, { content: 'x', once: KEY }).then(() => null, (e: unknown) => e)
    expect(isTaken(err)).toBe(true)
    expect(t.count()).toBe(1)
  })
  test('a deleted post does not come back', async () => {
    const t = await setup()
    const { body } = await t.post({ content: 'gone soon', once: KEY })
    await t.send('DELETE', `/posts/${body.post!.id}`, t.ann)
    expect((await t.post({ content: 'gone soon', once: KEY })).status).toBe(200)
    expect(t.count()).toBe(0)
  })
  test('it is answered before anything else: the post it replied to may be gone', async () => {
    const t = await setup()
    const parent = (await t.post({ content: 'parent' })).body.post!.id
    await t.post({ content: 'reply', inReplyTo: parent, once: KEY })
    await t.send('DELETE', `/posts/${parent}`, t.ann)
    expect((await t.post({ content: 'reply', inReplyTo: parent, once: KEY })).body.before).toBe(true)
  })
  test('a refusal keeps no number', async () => {
    const t = await setup()
    expect((await t.post({ content: '', once: KEY })).status).toBe(400)
    expect((await t.post({ content: 'reply', inReplyTo: 'nowhere', once: KEY })).status).toBe(404)
    expect((await t.post({ content: 'now', once: KEY })).status).toBe(201)
  })
  test('the number of another member says nothing', async () => {
    const t = await setup()
    await t.post({ content: 'mine', once: KEY })
    const bob = await t.register('bob@x.test') // not approved yet, so this waits
    expect(await t.known(KEY, bob)).toEqual({ known: false })
    expect((await t.post({ content: 'theirs', once: KEY }, bob)).status).toBe(202)
  })
  test('what waits for review: known, without an id', async () => {
    const t = await setup()
    const new_ = await t.register('new@x.test')
    expect((await t.post({ content: 'hi', once: KEY }, new_)).status).toBe(202)
    expect((await t.post({ content: 'hi', once: KEY }, new_)).body).toEqual({ before: true, post: null, held: true })
    expect(t.repo.people.listHeld((await t.me(new_)).user.id)).toHaveLength(1)
  })
  test('words added to a like keep the number, a quote too', async () => {
    const t = await setup()
    const liked = (await t.post({ content: 'a post' })).body.post!.id
    await t.send('POST', '/acts', t.ann, { does: 'like', post: liked })
    await t.post({ content: 'so good', act: { does: 'like', post: liked }, once: KEY })
    expect(await t.known(KEY)).toMatchObject({ known: true })
    expect((await t.post({ content: 'so good', act: { does: 'like', post: liked }, once: KEY })).body.before).toBe(true)
    await t.post({ content: 'quoted', quote: liked, once: OTHER })
    expect(await t.known(OTHER)).toMatchObject({ known: true })
  })
  // Two at the same moment can both pass the first look. Here the second one's finds nothing, so it runs on into
  // what the first one did.
  const late = (t: Awaited<ReturnType<typeof setup>>) => vi.spyOn(t.service, 'byNumber').mockReturnValueOnce(undefined)
  test('too late for the first look: the post is out', async () => {
    const t = await setup()
    const { body } = await t.post({ content: 'x', once: KEY })
    late(t)
    const again = await t.post({ content: 'x', once: KEY })
    expect([again.status, again.body]).toEqual([200, { before: true, post: { id: body.post!.id }, held: false }])
    expect(t.count()).toBe(1)
  })
  test('too late for the first look: the last place in the waiting list is taken', async () => {
    const t = await setup()
    const new_ = await t.register('new@x.test')
    for (let i = 0; i < 9; i++) await t.post({ content: `p${i}` }, new_)
    await t.post({ content: 'tenth', once: KEY }, new_)
    late(t)
    expect((await t.post({ content: 'tenth', once: KEY }, new_)).body).toEqual({ before: true, post: null, held: true })
  })
  test('too late for the first look: a held post has the picture', async () => {
    const t = await setup()
    const new_ = await t.register('new@x.test')
    const res = await t.app.request('/me/pictures', { method: 'POST', headers: { cookie: new_, 'content-type': 'application/octet-stream' }, body: new Uint8Array(smallPicture) })
    const pictures = [{ id: ((await res.json()) as { id: string }).id, alt: '' }]
    expect((await t.post({ pictures, once: KEY }, new_)).status).toBe(202)
    late(t)
    expect((await t.post({ pictures, once: KEY }, new_)).body).toEqual({ before: true, post: null, held: true })
  })
  test('too late for the first look: the like has its words', async () => {
    const t = await setup()
    const liked = (await t.post({ content: 'a post' })).body.post!.id
    await t.send('POST', '/acts', t.ann, { does: 'like', post: liked })
    const words = { content: 'so good', act: { does: 'like', post: liked }, once: KEY }
    await t.post(words)
    late(t)
    const again = await t.post(words)
    expect([again.status, again.body.before]).toEqual([200, true])
  })
  test('the refusals of a full list and of a response that is gone say which they are', async () => {
    const t = await setup()
    const parent = (await t.post({ content: 'parent' })).body.post!.id
    expect((await t.post({ content: 'x', inReplyTo: parent, answers: 'gone' })).body.code).toBe('response')
    const new_ = await t.register('new@x.test')
    for (let i = 0; i < 10; i++) await t.post({ content: `p${i}` }, new_)
    expect((await t.post({ content: 'eleventh', once: KEY }, new_)).body.code).toBe('full')
    expect(await t.known(KEY, new_)).toEqual({ known: false })
  })
  test('only a UUID is a number; without one nothing changes', async () => {
    const t = await setup()
    expect((await t.post({ content: 'x', once: 'abc' })).status).toBe(400)
    expect((await t.post({ content: 'x', once: 7 })).status).toBe(400)
    await t.post({ content: 'same' })
    await t.post({ content: 'same' })
    expect(t.count()).toBe(2)
  })
})
