import { test, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { makeTestApp, PUB } from './approval-helper.ts'
import type { PageAnswer } from '../src/domain/fetch-page.ts'
import type { PhotoAnswer } from '../src/cards/photo.ts'
import type { ReviewEntry } from '../src/storage/people-sqlite.ts'
import { onlyOne } from '../src/housekeeping.ts'
import { activateLogicalV2, createStreamSource } from '../src/logical/runtime.ts'

const photo = readFileSync(new URL('./fixtures/photo.jpg', import.meta.url))
const PIC = 'https://ann.test/me.jpg', SITE = 'https://ann.test/'
const EMPTY = { bio: '', role: '', pronouns: '', place: '', links: [] as string[] }
const FULL = { bio: 'Hello\nthere', role: 'Baker', pronouns: 'she/her', place: 'Ghent, Belgium', links: [SITE, 'https://code.test/ann'] }
const wire = (f: typeof EMPTY, avatar: string | null = null) => ({ ...f, links: f.links.map((url) => ({ url, verified: false })), avatar })
const URI = /^data:image\/jpeg;base64,\/9j\//

const page = (html: string, url = SITE): PageAnswer => ({ kind: 'page', html, url })

async function setup() {
  const fetchPage = vi.fn(async (_url: string): Promise<PageAnswer> => page('<p>nothing</p>'))
  const fetchPicture = vi.fn(async (_url: string): Promise<PhotoAnswer> => ({ ok: photo }))
  const checker = { check: vi.fn(async (_id: string, _urls: string[]): Promise<void> => {}), sweep: vi.fn(async () => 0) }
  const t = await makeTestApp({ profiles: { fetchPage, fetchPicture, fetchJson: fetchPage, checker } })
  const admin = await t.admin()
  await t.me(admin)
  const json = async (res: Response | Promise<Response>) => { const r = await res; return { status: r.status, body: await r.json() as any } } // eslint-disable-line @typescript-eslint/no-explicit-any
  const put = (cookie: string, body: unknown) => json(t.send('PUT', '/me/profile', cookie, body))
  const imp = (cookie: string, url: unknown = SITE) => json(t.send('POST', '/me/profile/import', cookie, { url }))
  const get = (path: string, cookie = '') => json(t.send('GET', path, cookie))
  const ann = await t.register('ann@x.test') // waits for approval
  const { user } = await t.me(ann)
  const approve = () => t.repo.people.stampApproved(user.id, new Date().toISOString())
  return { ...t, admin, ann, user, approve, fetchPage, fetchPicture, checker, put, imp, get }
}

test('a profile is saved, and read back by its owner and by visitors', async () => {
  const t = await setup()
  t.approve()
  expect(await t.get('/me/profile', t.ann)).toEqual({ status: 200, body: { profile: wire(EMPTY), picture: null } })
  const saved = await t.put(t.ann, { ...FULL, pictureUrl: 'ann.test/me.jpg' })
  expect(t.fetchPicture).toHaveBeenCalledWith(PIC)
  const { avatar } = saved.body.profile
  expect(avatar).toMatch(/^[0-9a-f]{16}$/)
  expect(saved).toEqual({ status: 200, body: { profile: wire(FULL, avatar) } })
  const mine = await t.get('/me/profile', t.ann)
  expect(mine.body).toEqual({ profile: wire(FULL, avatar), picture: expect.stringMatching(URI) })
  // The own picture stands at the top of every page.
  expect((await t.get('/me', t.ann)).body.user).toMatchObject({ handle: t.user.handle, avatar })

  const h = t.user.handle
  expect(await t.get(`/users/${h}/profile`)).toEqual({ status: 200, body: { handle: h, displayName: t.user.displayName, profile: wire(FULL, avatar) } })
  expect((await t.get(`/users/${h}/stats`)).body).toMatchObject({ kind: 'local', displayName: t.user.displayName, profile: wire(FULL, avatar) })
  const res = await t.app.request(`/users/${h.toUpperCase()}/avatar.jpg?v=${avatar}`)
  expect([res.status, res.headers.get('content-type'), res.headers.get('cache-control'), res.headers.get('x-content-type-options')])
    .toEqual([200, 'image/jpeg', 'public, max-age=86400', 'nosniff'])
  expect(`data:image/jpeg;base64,${Buffer.from(await res.arrayBuffer()).toString('base64')}`).toBe(mine.body.picture)
  // nothing keeps the address it came from
  expect(JSON.stringify(t.repo.raw.prepare('SELECT * FROM profiles').all())).not.toContain('me.jpg')
})

test('a picture left out stays, null removes it', async () => {
  const t = await setup()
  t.approve()
  const { avatar } = (await t.put(t.ann, { ...EMPTY, pictureUrl: PIC })).body.profile
  expect((await t.put(t.ann, FULL)).body.profile.avatar).toBe(avatar)
  expect(t.fetchPicture).toHaveBeenCalledTimes(1)
  expect((await t.put(t.ann, { ...FULL, pictureUrl: null })).body.profile.avatar).toBeNull()
  expect((await t.app.request(`/users/${t.user.handle}/avatar.jpg`)).status).toBe(404)
})

test.each([
  [{ bio: undefined }, 'bio'], [{ bio: 'x'.repeat(501) }, 'bio'], [{ role: 'a\u202Eb' }, 'role'], [{ pronouns: 'x'.repeat(41) }, 'pronouns'], [{ place: 5 }, 'place'],
  [{ links: 'x' }, 'links'], [{ links: ['ftp://a.test/'] }, 'links'], [{ links: [`${PUB}/u/ann`] }, 'links'], [{ links: Array.from({ length: 11 }, (_, i) => `https://a.test/${i}`) }, 'links'],
  [{ pictureUrl: 5 }, 'pictureUrl'], [{ pictureUrl: ' ' }, 'pictureUrl'], [{ pictureUrl: 'x'.repeat(2049) }, 'pictureUrl'],
])('a save with %j is refused and names the field', async (over, field) => {
  const t = await setup()
  const res = await t.put(t.ann, { ...FULL, ...over })
  expect(res).toEqual({ status: 400, body: { error: expect.any(String), field } })
  expect(t.fetchPicture).not.toHaveBeenCalled()
  expect((await t.get('/me/profile', t.ann)).body.profile).toEqual(wire(EMPTY))
})

test('a picture that fails refuses the save with the reason and changes nothing', async () => {
  const t = await setup()
  await t.put(t.ann, FULL)
  t.checker.check.mockClear()
  t.fetchPicture.mockResolvedValueOnce({ why: 'that picture is too large: at most 5 MB' })
  expect(await t.put(t.ann, { ...EMPTY, pictureUrl: PIC })).toEqual({ status: 400, body: { error: 'that picture is too large: at most 5 MB', field: 'pictureUrl' } })
  expect((await t.get('/me/profile', t.ann)).body.profile).toEqual(wire(FULL))
  expect(t.checker.check).not.toHaveBeenCalled()
})

test('guests and visitors have no profile to edit', async () => {
  const t = await setup()
  const guest = await t.guest()
  for (const [method, path] of [['GET', '/me/profile'], ['PUT', '/me/profile'], ['POST', '/me/profile/import']] as const) {
    const body = method === 'GET' ? undefined : { ...FULL, url: SITE }
    expect((await t.send(method, path, guest, body)).status, path).toBe(403)
    expect((await t.send(method, path, '', body)).status, path).toBe(401)
  }
  expect(t.fetchPage).not.toHaveBeenCalled()
})

test('bodies that are not JSON are a 400', async () => {
  const t = await setup()
  for (const [method, path] of [['PUT', '/me/profile'], ['POST', '/me/profile/import']] as const) {
    const res = await t.app.request(path, { method, headers: { cookie: t.ann }, body: '{' })
    expect([res.status, await res.json()]).toEqual([400, { error: 'body invalid' }])
  }
})

test('saving starts a check of the links without a mark, new ones first, and does not wait for it', async () => {
  const t = await setup()
  t.checker.check.mockImplementation(() => new Promise(() => {}))
  await t.put(t.ann, { ...EMPTY, links: [SITE] })
  await t.put(t.ann, FULL)
  t.repo.raw.prepare(`UPDATE profile_links SET verified_at = '2026-12-29T00:00:00.000Z' WHERE url = ?`).run(SITE)
  await t.put(t.ann, FULL)
  expect(t.checker.check.mock.calls).toEqual([
    [t.user.id, [SITE]], [t.user.id, ['https://code.test/ann', SITE]], [t.user.id, ['https://code.test/ann']],
  ])
})

test('a rename checks every link again, by the form and by an API key; a new display name does not', async () => {
  const t = await setup()
  t.approve()
  await t.put(t.ann, FULL)
  t.checker.check.mockClear()
  await t.send('PATCH', '/me', t.ann, { displayName: 'Ann', handle: t.user.handle })
  expect(t.checker.check).not.toHaveBeenCalled()
  expect((await t.send('PATCH', '/me', t.ann, { handle: 'ann' })).status).toBe(200)
  expect(t.checker.check.mock.calls).toEqual([[t.user.id, FULL.links]])
  const { key } = (await (await t.send('POST', '/me/api-keys', t.ann, { name: 'k', permissions: { profile: ['write'] } })).json()) as { key: string }
  const res = await t.app.request('/me/api-profile', { method: 'PATCH', headers: { 'content-type': 'application/json', 'x-api-key': key }, body: JSON.stringify({ handle: 'ann2' }) })
  expect(res.status).toBe(200)
  expect(t.checker.check).toHaveBeenCalledTimes(2)
})

test('30 saves an hour, refused ones included', async () => {
  const t = await setup()
  for (let i = 0; i < 30; i++) expect((await t.put(t.ann, { bio: 5 })).status).toBe(400)
  expect((await t.put(t.ann, FULL)).status).toBe(429)
  expect((await t.put(await t.register('bob@x.test'), FULL)).status).toBe(200)
})

test('10 imports an hour, failed ones included', async () => {
  const t = await setup()
  t.fetchPage.mockResolvedValue({ kind: 'unreachable', why: 'no answer' })
  for (let i = 0; i < 10; i++) expect((await t.imp(t.ann)).status).toBe(400)
  expect((await t.imp(t.ann)).status).toBe(429)
  expect(t.fetchPage).toHaveBeenCalledTimes(10)
})

test('60 imports an hour for everyone; one person out of slots uses none of them', async () => {
  const t = await setup()
  t.fetchPage.mockResolvedValue({ kind: 'gone' })
  for (let i = 0; i < 30; i++) await t.imp(t.ann)
  for (let n = 0; n < 5; n++) {
    const cookie = await t.register(`p${n}@x.test`)
    for (let i = 0; i < 10; i++) expect((await t.imp(cookie)).status).toBe(400)
  }
  expect((await t.imp(await t.register('late@x.test'))).status).toBe(429)
  expect(t.fetchPage).toHaveBeenCalledTimes(60)
})

test('one save or import at a time for one person; others are not held up', async () => {
  const t = await setup()
  let finish = (_: PhotoAnswer): void => {}
  t.fetchPicture.mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
  const first = t.put(t.ann, { ...FULL, pictureUrl: PIC })
  await vi.waitFor(() => expect(t.fetchPicture).toHaveBeenCalled())
  expect((await t.put(t.ann, { ...EMPTY, pictureUrl: PIC })).status).toBe(429)
  // refused without having fetched anything, so none of these costs a slot
  for (let i = 0; i < 30; i++) expect((await t.put(t.ann, FULL)).status).toBe(429)
  for (let i = 0; i < 10; i++) expect((await t.imp(t.ann)).status).toBe(429)
  expect((await t.put(await t.register('bob@x.test'), FULL)).status).toBe(200)
  finish({ ok: photo })
  expect((await first).status).toBe(200)
  expect((await t.put(t.ann, FULL)).status).toBe(200)
  expect((await t.imp(t.ann)).body.error).toMatch(/^No h-card/)
  expect(t.fetchPicture).toHaveBeenCalledTimes(1)
})

test('an account deleted while its picture is fetched is a 404, not a crash', async () => {
  const t = await setup()
  t.fetchPicture.mockImplementationOnce(async () => { await t.service.deletePerson(t.user.id); return { ok: photo } })
  expect((await t.put(t.ann, { ...FULL, pictureUrl: PIC })).status).toBe(404)
})

const CARD = `<div class="h-card"><a class="p-name u-url" href="/">Ann Example</a><img class="u-photo" src="/me.jpg">
  <p class="p-note">Bakes  bread</p><span class="p-job-title">Baker</span><span class="p-pronouns">she/her</span><span class="p-locality">Ghent</span>
  <a rel="me" href="https://code.test/ann">code</a><a rel="me" href="${PUB}/u/ann">here</a></div>`

test('an import answers with a draft and stores nothing', async () => {
  const t = await setup()
  t.fetchPage.mockResolvedValue(page(CARD))
  const res = await t.imp(t.ann, ' ann.test ')
  expect(t.fetchPage).toHaveBeenCalledWith('https://ann.test')
  expect(t.fetchPicture).toHaveBeenCalledWith(PIC)
  expect(res).toEqual({ status: 200, body: { found: 'card', draft: {
    name: 'Ann Example', bio: 'Bakes bread', role: 'Baker', pronouns: 'she/her', place: 'Ghent', links: [SITE, 'https://code.test/ann'],
    pictureUrl: PIC, picturePreview: expect.stringMatching(URI),
  } } })
  expect((await t.get('/me/profile', t.ann)).body).toEqual({ profile: wire(EMPTY), picture: null })
  expect(t.repo.raw.prepare('SELECT count(*) FROM profiles').pluck().get()).toBe(0)
  expect(t.checker.check).not.toHaveBeenCalled()
})

test('a draft is cut to what a save accepts', async () => {
  const t = await setup()
  const long = (n: number) => '\u200B' + '🍞'.repeat(n)
  t.fetchPage.mockResolvedValue(page(`<div class="h-card"><span class="p-name">${long(300)}</span><p class="p-note">${long(600)}</p><span class="p-role">${long(200)}</span>
    <span class="p-pronoun">${long(50)}</span><span class="p-locality">${long(200)}</span>${Array.from({ length: 20 }, (_, i) => `<a rel="me" href="https://l${i}.test/">x</a>`).join('')}</div>`))
  const { draft } = (await t.imp(t.ann)).body
  expect(draft).toMatchObject({ name: '🍞'.repeat(100), bio: '🍞'.repeat(500), role: '🍞'.repeat(100), pronouns: '🍞'.repeat(40), place: '🍞'.repeat(100), pictureUrl: null, picturePreview: null })
  expect(draft.links).toEqual([SITE, ...Array.from({ length: 9 }, (_, i) => `https://l${i}.test/`)])
  const { name, pictureUrl: _, picturePreview: __, ...fields } = draft
  expect((await t.put(t.ann, fields)).status).toBe(200)
  expect((await t.send('PATCH', '/me', t.ann, { displayName: name })).status).toBe(200)
})

test('a picture that fails leaves the rest of the draft, which can be saved as it is', async () => {
  const t = await setup()
  t.fetchPage.mockResolvedValue(page(CARD))
  t.fetchPicture.mockResolvedValue({ why: 'that picture is too large: at most 5 MB' })
  const { status, body } = await t.imp(t.ann)
  expect(status).toBe(200)
  expect(body.draft).toMatchObject({ name: 'Ann Example', bio: 'Bakes bread', pictureUrl: null, picturePreview: null })
})

test('without an h-card the rel=me links fill in the links, the website first', async () => {
  const t = await setup()
  t.fetchPage.mockResolvedValue(page('<a rel="me" href="https://code.test/ann">x</a><a rel="me" href="http://www.ann.test">me</a>'))
  expect((await t.imp(t.ann)).body).toEqual({ found: 'links', draft: { ...EMPTY, name: '', links: [SITE, 'https://code.test/ann'], pictureUrl: null, picturePreview: null } })
})

test.each<[string, PageAnswer, string]>([
  ['nothing on the page', page('<p>hi</p>'), 'No h-card found on that page. You can fill in the form.'],
  ['only a link back here', page(`<a rel="me" href="${PUB}/u/ann">x</a>`), 'No h-card found on that page. You can fill in the form.'],
  ['a page too large to read', page('x'.repeat(2 * 1024 * 1024 + 1)), 'that page could not be read'],
  ['a missing page', { kind: 'gone' }, 'there is no page at that address'],
  ['a refused address', { kind: 'refused', why: 'because' }, 'because'],
  ['no answer', { kind: 'unreachable', why: 'because' }, 'because'],
])('an import of %s is a 400 with only the reason', async (_name, answer, error) => {
  const t = await setup()
  t.fetchPage.mockResolvedValue(answer)
  expect(await t.imp(t.ann)).toEqual({ status: 400, body: { error } })
})

test('an import needs an address', async () => {
  const t = await setup()
  for (const url of [null, 5, '', '  ', 'x'.repeat(2049)]) expect(await t.imp(t.ann, url)).toEqual({ status: 400, body: { error: 'url invalid' } })
  expect(t.fetchPage).not.toHaveBeenCalled()
})

test('someone waiting sees their own profile, others get a 404, and the review shows it', async () => {
  const t = await setup()
  await t.put(t.ann, { ...FULL, pictureUrl: PIC })
  const h = t.user.handle
  for (const path of [`/users/${h}/profile`, `/users/${h}/avatar.jpg`, '/users/nobody/profile', '/users/nobody/avatar.jpg']) expect((await t.app.request(path)).status, path).toBe(404)
  expect((await t.get(`/users/${h}/stats`)).status).toBe(404)
  expect((await t.get(`/users/${h}/stats`, t.ann)).body.profile.bio).toBe(FULL.bio)
  expect((await t.get('/me/profile', t.ann)).status).toBe(200)

  const list = async () => ((await t.get('/admin/review', t.admin)).body.items as ReviewEntry[]).find((e) => e.id === t.user.id)!
  const seen = await list()
  expect(seen.profile).toEqual({ ...FULL, picture: expect.stringMatching(URI), updatedAt: expect.any(String) })
  expect((await t.get(`/admin/people/${t.user.id}`, t.admin)).body.profile).toEqual(seen.profile)
  const approve = (profileUpdatedAt: unknown) =>
    t.send('POST', `/admin/review/${t.user.id}/approve`, t.admin, { handle: seen.handle, displayName: seen.displayName, postIds: [], profileUpdatedAt })
  expect((await approve(undefined)).status).toBe(400)
  await new Promise((r) => setTimeout(r, 2)) // the next save must not share a millisecond
  await t.put(t.ann, { ...FULL, bio: 'CHEAP PILLS' })
  expect((await approve(seen.profile.updatedAt)).status).toBe(409)
  expect((await approve(null)).status).toBe(409)
  expect((await approve((await list()).profile.updatedAt)).status).toBe(200)
  expect((await t.get(`/users/${h}/profile`)).body.profile.bio).toBe('CHEAP PILLS')
  expect((await t.app.request(`/users/${h}/avatar.jpg`)).status).toBe(200)
})

test('an admin removes a profile and leaves the account', async () => {
  const t = await setup()
  t.approve()
  await t.put(t.ann, { ...FULL, pictureUrl: PIC })
  const path = `/admin/people/${t.user.id}/profile`
  expect((await t.send('DELETE', path, t.ann)).status).toBe(403)
  expect((await t.send('DELETE', '/admin/people/nobody/profile', t.admin)).status).toBe(404)
  const remote = await t.repo.createRemoteUser({ handle: 'far', displayName: 'Far', feedUrl: 'https://far.test/rss.xml' })
  expect((await t.send('DELETE', `/admin/people/${remote.id}/profile`, t.admin)).status).toBe(409)
  expect(await (await t.send('DELETE', path, t.admin)).json()).toEqual({ ok: true })
  expect((await t.get(`/users/${t.user.handle}/profile`)).body).toEqual({ handle: t.user.handle, displayName: t.user.displayName, profile: wire(EMPTY) })
  expect((await t.get('/me/profile', t.ann)).body.picture).toBeNull()
})

test('the author of a post carries the picture; saving a profile makes nobody reload', async () => {
  const t = await setup()
  t.approve()
  activateLogicalV2(t.db, new Date().toISOString())
  const stream = createStreamSource(t.db)
  const { afterSequence, generation } = stream.current()
  await t.send('POST', '/posts', t.ann, { content: 'hi' })
  const author = async () => (await t.get('/timeline')).body.timeline[0].selectedAuthor
  expect(await author()).toEqual({ kind: 'local', id: t.user.id, handle: t.user.handle, displayName: t.user.displayName, avatar: null })
  const rows = () => t.repo.raw.prepare('SELECT count(*) FROM logical_journal_v2').pluck().get()
  const before = rows()
  const { avatar } = (await t.put(t.ann, { ...FULL, pictureUrl: PIC })).body.profile
  expect(rows()).toBe(before)
  expect(await author()).toMatchObject({ avatar })
  const { frames } = stream.batch({ afterSequence, generation, viewer: { localAccountId: null }, limit: 10 })
  expect(frames).toMatchObject([{ event: { item: { selectedAuthor: { avatar } } } }])
})

test('hourly work that is still running is not started again, and a failure does not stop the next', async () => {
  let finish = (_: number): void => {}
  const sweep = vi.fn((): Promise<number> => new Promise((resolve) => { finish = resolve }))
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  const run = onlyOne('link sweep', sweep)
  const first = run()
  await run()
  expect(sweep).toHaveBeenCalledTimes(1)
  finish(1)
  await first
  sweep.mockRejectedValueOnce(new Error('broken'))
  await run()
  expect(errors).toHaveBeenCalledWith('link sweep failed:', 'broken')
  void run()
  expect(sweep).toHaveBeenCalledTimes(3)
  errors.mockRestore()
})
