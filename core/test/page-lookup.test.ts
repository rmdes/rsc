import { test, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import type { PhotoAnswer } from '../src/cards/photo.ts'
import { createPageFetcher, type PageAnswer } from '../src/domain/fetch-page.ts'
import { createPageLookup, type LookupDeps } from '../src/domain/page-lookup.ts'
import { readPageCard } from '../src/domain/read-page.ts'
import type { LogicalItemDto } from '../src/logical/types.ts'
import { feedItem, makeTestApp, PUB } from './approval-helper.ts'

const JPEG = readFileSync(new URL('./fixtures/photo.jpg', import.meta.url))
const URI = /^data:image\/jpeg;base64,\/9j\//
const T = '2026-12-30T10:00:00.000Z'
const FEED = 'https://jane.example/feed.xml'
const PAGE = 'https://jane.example/a', PHOTO = 'https://jane.example/me.jpg', PICTURE = 'https://jane.example/cake.jpg'
const HTML = `<article class="h-entry"><h1 class="p-name">On bread</h1><a class="u-url" href="/a"></a><p class="p-summary">How to bake.</p>
  <img class="u-featured" src="/cake.jpg"><div class="p-author h-card"><a class="p-name u-url" href="https://jane.example/">Jane</a><img class="u-photo" src="/me.jpg"></div>
  <div class="e-content">First, flour.</div></article>`
// The same page, but its author has only a name and an address.
const by = (home: string) => `<article class="h-entry"><h1 class="p-name">On bread</h1><a class="u-url" href="/a"></a>
  <a class="p-author h-card" href="${home}"></a><div class="e-content">First, flour.</div></article>`
const HOME = '<div class="h-card"><a class="p-name u-url u-uid" href="/jane">Jane Doe</a><img class="u-photo" src="/me.jpg"></div>'
const OEMBED = '<title>Watch</title><link rel="alternate" type="application/json+oembed" href="https://video.example/oembed?u=1">'

const BUSY = 'RSC is still reading other pages. Try again in a moment.'
const TOO_MANY = 'You have looked up many pages. Try again in an hour, or publish with the address alone.'
const OURS = { kind: 'refused', why: 'That is a page of this site. You can reply to its posts.' }
const NOT_WEB = { kind: 'refused', why: 'That is not a web address.' }

async function setup() {
  const web: Record<string, PageAnswer | string> = {} // a string is the HTML at that very address
  const answer = async (url: string): Promise<PageAnswer> => {
    const a = web[url] ?? { kind: 'gone' }
    return typeof a === 'string' ? { kind: 'page', html: a, url } : a
  }
  const fetchPage = vi.fn(answer), fetchJson = vi.fn(answer)
  const fetchPicture = vi.fn(async (_url: string): Promise<PhotoAnswer> => ({ ok: JPEG }))
  const checker = { check: vi.fn(async () => {}), sweep: vi.fn(async () => 0) }
  const t = await makeTestApp({ profiles: { fetchPage, fetchPicture, fetchJson, checker } })
  const member = async (name: string, approved = true) => {
    const cookie = await t.register(`${name}@x.test`)
    const { user } = await t.me(cookie)
    if (approved) t.repo.people.stampApproved(user.id, T)
    return { ...user, cookie }
  }
  const json = async (res: Response) => ({ status: res.status, body: await res.json() as any }) // eslint-disable-line @typescript-eslint/no-explicit-any
  const ann = await member('ann')
  const ask = async (cookie: string, url: unknown) => json(await t.send('POST', '/me/page-cards', cookie, { url }))
  const look = async (url: string, cookie = ann.cookie) => {
    const { status, body } = await ask(cookie, url)
    expect(status).toBe(200)
    return body
  }
  const post = async (body: Record<string, unknown>, cookie = ann.cookie) => json(await t.send('POST', '/posts', cookie, { content: 'hi', ...body }))
  const item = async (id: string) => ((await (await t.send('GET', `/post/${id}`)).json()) as { item: LogicalItemDto }).item
  return { ...t, web, ann, member, ask, look, post, item, fetchPage, fetchPicture, fetchJson }
}
type Setup = Awaited<ReturnType<typeof setup>>

// Everything of the lookup itself, with the real page thread and store.
function direct(t: Setup, over: Partial<LookupDeps> = {}) {
  return createPageLookup({
    publicUrl: PUB, cards: t.service.pageCards, visibleItem: (id) => t.store.replyTargetVisible(id), itemsAt: (page) => t.store.itemsAt(page),
    fetchPage: t.fetchPage, fetchJson: t.fetchJson, fetchPicture: t.fetchPicture, readCard: readPageCard, ...over,
  })
}

test('the address of a post here leads to it, however this site is spelled, without a request', async () => {
  const t = await setup()
  const { id } = (await t.post({})).body.post
  for (const at of [PUB, 'http://rsc.test', 'https://www.rsc.test', 'https://RSC.test.', 'https://rsc.test:443', 'https://rsc.test:8443', 'rsc.test']) {
    expect(await t.look(`${at}/post/${id}`), at).toEqual({ kind: 'post', id })
    for (const path of ['/about', '/', '', '/post/', '/post/nothing', `/post/${id}/card.jpg`, `/users/${t.ann.handle}`]) expect(await t.look(at + path), at + path).toEqual(OURS)
  }
  expect(await t.look(` ${PUB}/post/${id}/?utm_source=x#replies `)).toEqual({ kind: 'post', id })
  expect(t.fetchPage).not.toHaveBeenCalled()
})

test('a post that is waiting, hidden or deleted looks like one that never was', async () => {
  const t = await setup()
  const eve = await t.member('eve', false)
  expect((await t.post({}, eve.cookie)).status).toBe(202)
  const held = t.repo.people.listHeld(eve.id)[0]!.id
  const { id } = (await t.post({})).body.post
  await t.send('DELETE', `/posts/${id}`, t.ann.cookie)
  const hidden = await feedItem(t, FEED, PAGE)
  t.repo.raw.prepare(`UPDATE logical_items_v2 SET hidden_at = ? WHERE id = ?`).run(T, hidden)
  for (const p of [held, id, hidden, 'unknown']) expect(await t.look(`${PUB}/post/${p}`)).toEqual(OURS)
  // by its own address it is a page like any other
  t.web[PAGE] = HTML
  expect((await t.look(PAGE)).kind).toBe('card')
})

test.each(['', '  ', 'ftp://x.test/', 'file:///etc/passwd', 'https://u:p@x.test/', 'jane@x.test', 'mailto:jane@x.test', 'javascript:alert(1)', 'bread', 'localhost', 'localhost.:3000/x', 'https://', `https://x.test/${'a'.repeat(2048)}`, `https://${'é'.repeat(100_000)}.test/`])(
  'no web address: %.40s', async (url) => {
    const t = await setup()
    expect(await t.look(url)).toEqual(NOT_WEB)
    expect(t.fetchPage).not.toHaveBeenCalled()
  })

test('an address without a scheme means https', async () => {
  const t = await setup()
  for (const [typed, url] of [['example.com', 'https://example.com/'], ['example.com:8080/x', 'https://example.com:8080/x'], [' http://example.com/a#b ', 'http://example.com/a']] as const) {
    expect(await t.look(typed)).toEqual({ kind: 'bare', url, why: 'There is no page at that address.' })
    expect(t.fetchPage).toHaveBeenLastCalledWith(url)
  }
})

test('a post that came by feed is found by its link in another spelling, and by where an address leads', async () => {
  const t = await setup()
  const far = await feedItem(t, FEED, 'http://www.jane.example/a')
  expect(await t.look(PAGE)).toEqual({ kind: 'post', id: far })
  expect(await t.look(`${PUB}/post/${far}`)).toEqual({ kind: 'post', id: far })
  expect(t.fetchPage).not.toHaveBeenCalled()
  const { id } = (await t.post({})).body.post
  t.web['https://short.example/1'] = { kind: 'page', html: HTML, url: PAGE }
  t.web['https://short.example/2'] = { kind: 'page', html: HTML, url: `${PUB}/post/${id}` }
  t.web['https://short.example/3'] = { kind: 'page', html: HTML, url: 'https://www.rsc.test/admin' }
  expect(await t.look('https://short.example/1')).toEqual({ kind: 'post', id: far })
  expect(await t.look('https://short.example/2')).toEqual({ kind: 'post', id })
  expect(await t.look('https://short.example/3')).toEqual(OURS)
})

test('a page gives a card with its pictures, and asked again the same card without a request', async () => {
  const t = await setup()
  t.web['http://jane.example/old'] = { kind: 'page', html: HTML, url: PAGE }
  const found = await t.look('http://jane.example/old')
  expect(found).toEqual({
    kind: 'card', authorPhoto: expect.stringMatching(URI), picture: expect.stringMatching(URI),
    card: { id: expect.any(String), url: PAGE, site: 'jane.example', title: 'On bread', summary: 'How to bake.', author: { name: 'Jane', url: 'https://jane.example/' }, authorPhoto: true, picture: true },
  })
  expect(t.fetchPicture.mock.calls).toEqual([[PHOTO], [PICTURE]])
  expect(await t.look('http://jane.example/old#part')).toEqual(found)
  expect(t.fetchPage).toHaveBeenCalledTimes(1)
  // it came by feed in the meantime
  const far = await feedItem(t, FEED, PAGE)
  expect(await t.look('http://jane.example/old')).toEqual({ kind: 'post', id: far })
})

test('the author\'s page on the same site gives the name and the photo', async () => {
  const t = await setup()
  t.web[PAGE] = by('/jane')
  t.web['https://jane.example/jane'] = HOME
  const { card, authorPhoto } = await t.look(PAGE)
  expect(card).toMatchObject({ title: 'On bread', author: { name: 'Jane Doe', url: 'https://jane.example/jane' }, authorPhoto: true })
  expect(authorPhoto).toMatch(URI)
  expect(t.fetchPage.mock.calls).toEqual([[PAGE], ['https://jane.example/jane']])
})

test('an author on another site is not asked, nor believed where their address leads to one', async () => {
  const t = await setup()
  t.web[PAGE] = by('https://famous.example/')
  expect((await t.look(PAGE)).card).toMatchObject({ author: { name: null, url: 'https://famous.example/' }, authorPhoto: false })
  expect(t.fetchPage).toHaveBeenCalledTimes(1)
  t.web['https://jane.example/b'] = by('/jane').replace('href="/a"', 'href="/b"')
  t.web['https://jane.example/jane'] = { kind: 'page', html: HOME, url: 'https://famous.example/jane' }
  expect((await t.look('https://jane.example/b')).card).toMatchObject({ author: { name: null, url: 'https://jane.example/jane' }, authorPhoto: false })
  // the page itself is not read twice
  t.web['https://jane.example/c'] = by('http://jane.example/c/').replace('href="/a"', 'href="/c"')
  t.fetchPage.mockClear()
  expect((await t.look('https://jane.example/c')).kind).toBe('card')
  expect(t.fetchPage).toHaveBeenCalledTimes(1)
})

test('on a site of several authors nobody gets the site owner\'s name or photo', async () => {
  const t = await setup()
  const site = '<div class="h-card"><img class="u-photo" src="/me.jpg" alt=""><a class="p-name u-url" rel="me" href="https://jane.example/">Site Owner</a></div>'
  const nobody = { author: { name: null }, authorPhoto: false }
  t.web[PAGE] = by('/author/bob')
  t.web['https://jane.example/author/bob'] = site // in every page's header
  expect((await t.look(PAGE)).card).toMatchObject(nobody)
  t.web['https://jane.example/b'] = by('/author/cy').replace('href="/a"', 'href="/b"')
  t.web['https://jane.example/author/cy'] = { kind: 'page', html: site, url: 'https://jane.example/' } // author pages switched off
  expect((await t.look('https://jane.example/b')).card).toMatchObject(nobody)
  // an address that moved within the site is still theirs, and the front page may be the author's own
  t.web['https://jane.example/c'] = by('/jane').replace('href="/a"', 'href="/c"')
  t.web['https://jane.example/jane'] = { kind: 'page', html: HOME.replace('/jane"', '/people/jane"'), url: 'https://jane.example/people/jane' }
  expect((await t.look('https://jane.example/c')).card).toMatchObject({ author: { name: 'Jane Doe' }, authorPhoto: true })
  t.web['https://jane.example/d'] = by('/').replace('href="/a"', 'href="/d"')
  t.web['https://jane.example/'] = site
  expect((await t.look('https://jane.example/d')).card).toMatchObject({ author: { name: 'Site Owner' }, authorPhoto: true })
})

test.each([
  ['only a commenter\'s card', '<div class="h-card"><a class="p-name u-url" href="https://bob.example/">Bob</a><img class="u-photo" src="/bob.jpg"></div>'],
  ['a guest\'s entry', '<article class="h-entry"><h2 class="p-name">T</h2><span class="p-author h-card">Bob<img class="u-photo" src="/bob.jpg"></span><div class="e-content">x</div></article>'],
  ['only a meta author', '<meta name="author" content="Bob">'],
])('an author\'s page with %s gives nobody\'s name or photo', async (_n, html) => {
  const t = await setup()
  t.web[PAGE] = by('/jane')
  t.web['https://jane.example/jane'] = html
  expect((await t.look(PAGE)).card).toMatchObject({ author: { name: null, url: 'https://jane.example/jane' }, authorPhoto: false })
  expect(t.fetchPicture).not.toHaveBeenCalled()
  // beside it, the owner's own card is taken
  t.web['https://jane.example/b'] = by('/jane2').replace('href="/a"', 'href="/b"')
  t.web['https://jane.example/jane2'] = html + HOME.replace('/jane"', '/jane2"')
  expect((await t.look('https://jane.example/b')).card).toMatchObject({ author: { name: 'Jane Doe' }, authorPhoto: true })
  expect(t.fetchPicture.mock.calls).toEqual([[PHOTO]])
})

test('oEmbed fills in author, thumbnail and a missing title, as plain text; its html is not used', async () => {
  const t = await setup()
  const said = { author_name: 'A\nVlogger\u202E', author_url: 'https://video.example/@a', title: 'Embedded', thumbnail_url: 'https://video.example/t.jpg', html: '<script>evil</script>' }
  t.web['https://video.example/oembed?u=1'] = JSON.stringify(said)
  t.web['https://video.example/1'] = OEMBED
  t.web['https://video.example/2'] = OEMBED.replace('<title>Watch</title>', '')
  const first = await t.look('https://video.example/1')
  expect(first.card).toMatchObject({ title: 'Watch', author: { name: 'A Vlogger', url: 'https://video.example/@a' }, authorPhoto: false, picture: true })
  expect(JSON.stringify(first)).not.toContain('evil')
  expect(t.fetchPicture.mock.calls).toEqual([['https://video.example/t.jpg']])
  expect((await t.look('https://video.example/2')).card.title).toBe('Embedded')
  expect(t.fetchJson).toHaveBeenCalledTimes(2)
  expect(t.fetchPage).toHaveBeenCalledTimes(2)
})

test('the thumbnail of YouTube is asked for in the size without black bars', async () => {
  const t = await setup()
  const video = 'https://www.youtube.com/watch?v=abc'
  t.web[`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(video)}`] = JSON.stringify({ title: 'Ferns', thumbnail_url: 'https://i.ytimg.com/vi/abc/hqdefault.jpg' })
  expect((await t.look(video)).card).toMatchObject({ title: 'Ferns', picture: true })
  expect(t.fetchPicture.mock.calls).toEqual([['https://i.ytimg.com/vi/abc/mqdefault.jpg']])
})

test.each(['null', '[]', '"x"', '{', '{"author_name":5,"title":{},"thumbnail_url":"javascript:x","author_url":[]}', JSON.stringify({ thumbnail_url: `https://${'é'.repeat(40_000)}.test/`, author_url: `https://${'é'.repeat(40_000)}.test/` })])('oEmbed that says %.60s adds nothing', async (said) => {
  const t = await setup()
  t.web['https://video.example/oembed?u=1'] = said
  t.web['https://video.example/1'] = OEMBED
  expect((await t.look('https://video.example/1')).card).toMatchObject({ title: 'Watch', author: null, picture: false })
})

test('a page that cannot be had or read leaves the address and the reason', async () => {
  const t = await setup()
  const bare = (url: string, why: string) => ({ kind: 'bare', url, why })
  t.web['https://a.example/down'] = { kind: 'unreachable', why: 'that page answered with error 500' }
  t.web['https://a.example/pdf'] = { kind: 'refused', why: 'that address is not a web page' }
  t.web['https://a.example/big'] = 'x'.repeat(2 * 1024 * 1024 + 1)
  expect(await t.look('https://a.example/none#x')).toEqual(bare('https://a.example/none', 'There is no page at that address.'))
  expect(await t.look('https://a.example/down')).toEqual(bare('https://a.example/down', 'That page answered with error 500.'))
  expect(await t.look('https://a.example/pdf')).toEqual(bare('https://a.example/pdf', 'That address is not a web page.'))
  expect(await t.look('https://a.example/big')).toEqual(bare('https://a.example/big', 'That page could not be read.'))
})

test('a private address, also behind a redirect, sounds like one that does not exist', async () => {
  const t = await setup()
  const fetchFn = vi.fn(async (_url: string) => new Response(null, { status: 302, headers: { location: 'http://10.0.0.5/admin' } }))
  const lookupFn = async (host: string) => {
    if (host === 'nowhere.example') throw new Error('ENOTFOUND')
    return [{ address: host === 'inside.example' ? '192.168.1.1' : '93.184.216.34' }]
  }
  const lookUp = direct(t, { fetchPage: createPageFetcher({ fetchFn: fetchFn as unknown as typeof fetch, lookupFn, isTombstoned: () => false }) })
  const whys = []
  for (const host of ['nowhere.example', 'inside.example', '127.0.0.1', '2130706433.', 'hop.example']) {
    const found = await lookUp({ id: t.ann.id, waits: false }, `http://${host}/`)
    whys.push('why' in found && found.kind === 'bare' ? found.why : found)
  }
  expect(new Set(whys)).toEqual(new Set(['RSC could not get anything from that address. Check it, or try again later.']))
  expect(fetchFn.mock.calls.map(([url]) => url)).toEqual(['http://hop.example/'])
})

test('a picture that fails is left out', async () => {
  const t = await setup()
  t.web[PAGE] = HTML
  t.fetchPicture.mockImplementation(async (url) => { if (url === PHOTO) return { why: 'no' }; throw new Error('broken') })
  expect(await t.look(PAGE)).toMatchObject({ kind: 'card', authorPhoto: null, picture: null, card: { title: 'On bread', authorPhoto: false, picture: false } })
})

test('what is not there in time is left out, nothing new is begun, and the place stays taken until the work ends', async () => {
  const t = await setup()
  let answer = (_: PageAnswer): void => {}
  t.web[PAGE] = by('/jane')
  t.fetchPage.mockImplementation((url) => (url === PAGE ? Promise.resolve({ kind: 'page', html: by('/jane'), url }) : new Promise((resolve) => { answer = resolve })))
  const readCard = vi.fn(readPageCard)
  const lookUp = direct(t, { limitMs: 1500, readCard })
  const ann = { id: t.ann.id, waits: false }
  expect(await lookUp(ann, PAGE)).toMatchObject({ kind: 'card', card: { title: 'On bread', author: { name: null, url: 'https://jane.example/jane' }, authorPhoto: false } })
  expect(await lookUp(ann, 'https://jane.example/b')).toEqual({ kind: 'bare', url: 'https://jane.example/b', why: BUSY })
  answer({ kind: 'page', html: HOME, url: 'https://jane.example/jane' })
  await new Promise((r) => setTimeout(r, 20))
  expect(readCard).toHaveBeenCalledTimes(1) // the page, not the author's
  expect(t.fetchPicture).not.toHaveBeenCalled()
  t.fetchPage.mockResolvedValue({ kind: 'gone' })
  expect(await lookUp(ann, 'https://jane.example/b')).toMatchObject({ why: 'There is no page at that address.' })
})

test('a page that does not answer in time is an address without a card', async () => {
  const t = await setup()
  t.fetchPage.mockReturnValue(new Promise(() => {}))
  expect(await direct(t, { limitMs: 50 })({ id: t.ann.id, waits: false }, PAGE)).toEqual({ kind: 'bare', url: PAGE, why: 'That page took too long to answer.' })
})

test('only registered members look pages up, and the body must hold an address', async () => {
  const t = await setup()
  expect((await t.ask(await t.guest(), PAGE)).status).toBe(403)
  expect((await t.ask('', PAGE)).status).toBe(401)
  for (const url of [undefined, null, 5, [PAGE]]) expect(await t.ask(t.ann.cookie, url)).toEqual({ status: 400, body: { error: 'url invalid' } })
  expect((await t.app.request('/me/page-cards', { method: 'POST', headers: { cookie: t.ann.cookie }, body: '{' })).status).toBe(400)
  expect(t.fetchPage).not.toHaveBeenCalled()
})

test('30 lookups an hour for a member, 5 for one who waits; what needs no request is free', async () => {
  const t = await setup()
  const eve = await t.member('eve', false)
  t.web[PAGE] = HTML
  for (const [who, max] of [[t.ann, 30], [eve, 5]] as const) {
    expect((await t.look(PAGE, who.cookie)).kind).toBe('card')
    for (let i = 1; i < max; i++) expect((await t.look('https://a.example/', who.cookie)).why).toBe('There is no page at that address.')
    expect(await t.look('https://a.example/', who.cookie)).toEqual({ kind: 'bare', url: 'https://a.example/', why: TOO_MANY })
    expect((await t.look(PAGE, who.cookie)).kind).toBe('card')
    expect(await t.look(`${PUB}/x`, who.cookie)).toEqual(OURS)
  }
  expect(t.fetchPage).toHaveBeenCalledTimes(35)
})

test('200 lookups an hour for the site; a member out of their own uses none of them', async () => {
  const t = await setup()
  const lookUp = direct(t)
  const why = async (id: string) => (await lookUp({ id, waits: false }, 'https://a.example/') as { why: string }).why
  for (let i = 0; i < 60; i++) await why('greedy')
  for (let i = 0; i < 170; i++) expect(await why(`m${i % 10}`)).toBe('There is no page at that address.')
  expect(await why('late')).toBe(TOO_MANY)
  expect(t.fetchPage).toHaveBeenCalledTimes(200)
})

test('a member refused because the site is out of lookups keeps their own', async () => {
  const t = await setup()
  const lookUp = direct(t)
  const why = async (id: string, waits = false) => (await lookUp({ id, waits }, 'https://a.example/') as { why: string }).why
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    for (let i = 0; i < 200; i++) await why(`m${i % 10}`)
    vi.setSystemTime(Date.now() + 59 * 60_000)
    for (let i = 0; i < 6; i++) expect(await why('late', true)).toBe(TOO_MANY)
    vi.setSystemTime(Date.now() + 2 * 60_000) // the site's hour is over, theirs is not
    expect(await why('late', true)).toBe('There is no page at that address.')
  } finally {
    vi.useRealTimers()
  }
})

test('one lookup at a time for a member and three for the site; a busy answer costs nothing', async () => {
  const t = await setup()
  const open: (() => void)[] = []
  t.fetchPage.mockImplementation(() => new Promise((resolve) => { open.push(() => resolve({ kind: 'gone' })) }))
  const lookUp = direct(t)
  const ask = (id: string) => lookUp({ id, waits: true }, PAGE) as Promise<{ why: string }>
  const first = ask('a')
  for (let i = 0; i < 10; i++) expect((await ask('a')).why).toBe(BUSY)
  const others = [ask('b'), ask('c')]
  expect((await ask('d')).why).toBe(BUSY)
  open.forEach((finish) => finish())
  await Promise.all([first, ...others])
  t.fetchPage.mockResolvedValue({ kind: 'gone' })
  for (let i = 0; i < 4; i++) expect((await ask('a')).why).toBe('There is no page at that address.')
  expect((await ask('a')).why).toBe(TOO_MANY)
  expect((await ask('d')).why).toBe('There is no page at that address.')
})

test('a lookup that breaks gives its place back; an account deleted meanwhile is a 404', async () => {
  const t = await setup()
  const add = vi.spyOn(t.service.pageCards, 'add').mockImplementationOnce(() => { throw new Error('disk full') })
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  t.web[PAGE] = HTML
  expect((await t.ask(t.ann.cookie, PAGE)).status).toBe(500)
  errors.mockRestore()
  add.mockRestore()
  t.fetchPicture.mockImplementationOnce(async () => { await t.service.deletePerson(t.ann.id); return { ok: JPEG } })
  expect((await t.ask(t.ann.cookie, PAGE)).status).toBe(404)
})

test('a reply is published with the address and the words of its card, whatever the browser says', async () => {
  const t = await setup()
  t.web['http://jane.example/old'] = { kind: 'page', html: HTML, url: PAGE }
  const { card } = await t.look('http://jane.example/old')
  const res = await t.post({ replyPage: { card: card.id, url: 'https://evil.example/', title: 'FORGED', author: { name: 'FORGED' } }, pageCard: { title: 'FORGED' } })
  expect(res.status).toBe(201)
  expect(await t.item(res.body.post.id)).toMatchObject({ content: 'hi', replyAddress: PAGE, pageCard: card, parentLogicalItemId: null })
})

test('the card of somebody else, and one that is gone, have to be read again', async () => {
  const t = await setup()
  const bob = await t.member('bob')
  t.web[PAGE] = HTML
  const { card } = await t.look(PAGE)
  const again = { status: 409, body: { error: 'that page has to be read again' } }
  expect(await t.post({ replyPage: { card: card.id } }, bob.cookie)).toEqual(again)
  expect(await t.post({ replyPage: { card: 'unknown' } })).toEqual(again)
  expect(((await (await t.send('GET', '/timeline')).json()) as { timeline: unknown[] }).timeline).toEqual([])
})

test('an address alone is kept without its fragment', async () => {
  const t = await setup()
  const res = await t.post({ replyPage: { url: `${PAGE}?x=1#part` } })
  expect(res.status).toBe(201)
  expect(await t.item(res.body.post.id)).toMatchObject({ replyAddress: `${PAGE}?x=1`, pageCard: null })
})

test('replyPage must be a card or the address of another site, for a post that answers nothing else', async () => {
  const t = await setup()
  const { id } = (await t.post({})).body.post
  const invalid = { status: 400, body: { error: 'replyPage invalid' } }
  for (const replyPage of [null, 5, 'x', [], {}, { card: 5 }, { card: '' }, { url: 5 }, { url: 'jane.example/a' }, { url: 'http://localhost/' }, { url: 'https://core:8787/x' }, { url: 'ftp://x.test/' }, { url: 'https://u:p@x.test/' }, { url: `https://x.test/${'a'.repeat(2048)}` }, { url: `https://${'é'.repeat(100_000)}.test/` },
    { url: `${PUB}/post/${id}` }, { url: 'http://www.RSC.test./about' }, { url: 'https://rsc.test:8443/' }]) expect(await t.post({ replyPage }), JSON.stringify(replyPage)?.slice(0, 60)).toEqual(invalid)
  expect(await t.post({ replyPage: { url: PAGE }, inReplyTo: id })).toEqual(invalid)
  expect(await t.post({ replyPage: { url: PAGE } }, await t.guest())).toEqual({ status: 403, body: { error: 'registration required' } })
})

test('the reply of a member who waits is held with its page', async () => {
  const t = await setup()
  const eve = await t.member('eve', false)
  t.web[PAGE] = HTML
  const { card, authorPhoto, picture } = await t.look(PAGE, eve.cookie)
  expect(await t.post({ replyPage: { card: card.id } }, eve.cookie)).toEqual({ status: 202, body: { held: true } })
  const held = await (await t.send('GET', '/me/held-posts', eve.cookie)).json() as { posts: { page: unknown }[] }
  expect(held.posts.map((h) => h.page)).toEqual([{ url: PAGE, card, authorPhoto, picture }])
  // waiting, so its pictures have no address yet
  expect((await t.app.request(`/page-cards/${card.id}/author.jpg`)).status).toBe(404)
})

test('the pictures of a card have an address while a post shows it', async () => {
  const t = await setup()
  t.web[PAGE] = HTML
  t.fetchPicture.mockImplementation(async (url) => (url === PHOTO ? { ok: JPEG } : { why: 'no' }))
  const { card, authorPhoto } = await t.look(PAGE)
  const get = (which: string, id = card.id) => t.app.request(`/page-cards/${id}/${which}.jpg`)
  expect((await get('author')).status).toBe(404)
  const { id } = (await t.post({ replyPage: { card: card.id } })).body.post
  const res = await get('author')
  expect([res.status, res.headers.get('content-type'), res.headers.get('cache-control'), res.headers.get('x-content-type-options')])
    .toEqual([200, 'image/jpeg', 'public, max-age=600', 'nosniff'])
  expect(`data:image/jpeg;base64,${Buffer.from(await res.arrayBuffer()).toString('base64')}`).toBe(authorPhoto)
  expect((await get('picture')).status).toBe(404)
  expect((await get('author', 'unknown')).status).toBe(404)
  await t.send('DELETE', `/posts/${id}`, t.ann.cookie)
  expect((await get('author')).status).toBe(404)
})

test('a video on YouTube: what YouTube says of it, not its page, which tells a server nothing', async () => {
  const t = await setup()
  for (const [i, asked] of ['https://www.youtube.com/watch?v=abc', 'https://youtu.be/abc', 'https://m.youtube.com/shorts/abc'].entries()) {
    t.web[`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(asked)}`] = { kind: 'page', url: 'x', html: JSON.stringify({ title: `Works ${i}`, author_name: 'Ann', author_url: 'https://www.youtube.com/@ann', thumbnail_url: 'https://i.ytimg.com/vi/abc/hqdefault.jpg' }) }
    expect(await t.look(asked)).toMatchObject({ card: { url: asked, title: `Works ${i}`, author: { name: 'Ann' }, picture: true } })
  }
  expect(t.fetchPage).not.toHaveBeenCalled()
  t.web['https://www.youtube.com/@ann'] = '<title>Ann</title>'
  expect(await t.look('https://www.youtube.com/@ann')).toMatchObject({ card: { title: 'Ann' } })
})
