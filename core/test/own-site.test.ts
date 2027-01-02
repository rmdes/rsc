// The member's own website as a target, by Micropub (plan 2026-12-31-own-site).
import { createHash, randomBytes } from 'node:crypto'
import Database from 'better-sqlite3'
import { expect, test, vi } from 'vitest'
import { createApp } from '../src/api/app.ts'
import { createSourceService } from '../src/domain/source-service.ts'
import type { PageAnswer } from '../src/domain/fetch-page.ts'
import { readPageLogin, readPageResponse } from '../src/domain/read-page.ts'
import { createWebsiteClient } from '../src/domain/website-login.ts'
import { createAcquisition } from '../src/logical/acquisition.ts'
import { drainReconciliation } from '../src/logical/reconcile.ts'
import { createAnswers } from '../src/networks/answers.ts'
import { createOut } from '../src/networks/out.ts'
import { createSite } from '../src/networks/site.ts'
import { NetworkStore } from '../src/networks/store.ts'
import { createNetworkWorker } from '../src/networks/worker.ts'
import { MIGRATIONS } from '../src/storage/sqlite.ts'
import { createWebmentionWorker } from '../src/webmentions/worker.ts'
import { makeTestApp, PUB } from './approval-helper.ts'
import { uniqueIp } from './auth-helper.ts'
import { smallPicture } from './picture-helper.ts'

const ME = 'https://ann.example/', FAR = 'https://far.example/1'
const lookupFn = async () => [{ address: '93.184.216.34' }]

// Ann's website with its login server and Micropub.
function website() {
  const w = {
    asked: [] as { url: string; body: any; key: string | null }[], posts: new Map<string, any>(), n: 0,
    head: `<link rel="indieauth-metadata" href="/meta"><link rel="micropub" href="/micropub">`, meta: {} as object, scope: 'create update delete media' as string | undefined, me: ME as unknown,
    media: true, status: 202, location: undefined as string | undefined, token: 'KEY-1', refresh: undefined as string | undefined, valid: 'KEY-1', challenge: '', down: false, renames: false, files: [] as string[],
  }
  const fetchFn = vi.fn(async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input)), at = `${init.method ?? 'GET'} ${url.pathname}`, headers = new Headers(init.headers), type = headers.get('content-type') ?? ''
    if (w.down) throw Object.assign(new TypeError('no'), { cause: { code: 'ECONNRESET' } })
    if (url.origin !== 'https://ann.example') return new Response('', { status: 404 })
    if (at === 'GET /') return new Response(`<html><head>${w.head}</head></html>`, { headers: { 'content-type': 'text/html' } })
    if (at === 'GET /meta') return Response.json({ issuer: 'https://ann.example', authorization_endpoint: 'https://ann.example/auth', token_endpoint: 'https://ann.example/token', ...w.meta })
    const raw = new Response(init.body as BodyInit, { headers: { 'content-type': type } })
    const body = !init.body ? null : type.includes('json') ? await raw.json() : Object.fromEntries(await raw.formData())
    w.asked.push({ url: at, body, key: headers.get('authorization') })
    if (at === 'POST /token') {
      if (body.action === 'revoke') return new Response('')
      if (body.grant_type === 'refresh_token') return body.refresh_token === w.refresh ? Response.json({ access_token: w.token = w.valid = 'KEY-2' }) : new Response('', { status: 400 })
      if (body.code !== 'CODE' || createHash('sha256').update(body.code_verifier).digest('base64url') !== w.challenge) return Response.json({ error: 'invalid_grant' }, { status: 400 })
      return Response.json({ access_token: w.token, token_type: 'Bearer', me: w.me, scope: w.scope, refresh_token: w.refresh })
    }
    if (headers.get('authorization') !== `Bearer ${w.valid}`) return new Response('', { status: 401 })
    if (at === 'GET /micropub') return Response.json(w.media ? { 'media-endpoint': 'https://ann.example/media' } : {})
    if (at === 'POST /media') w.files.push(body.file.name)
    if (at === 'POST /media') return new Response('', { status: 201, headers: { location: `/pictures/${++w.n}.jpg` } })
    if (at !== 'POST /micropub') return new Response('', { status: 404 })
    if (w.status >= 300) return new Response('', { status: w.status })
    if (body.action === 'delete') return new Response('', { status: w.posts.delete(body.url) ? 200 : 404 })
    if (body.action === 'update') {
      if (!w.renames) return new Response(null, { status: 204 })
      const to = `https://ann.example/posts/${++w.n}`
      w.posts.set(to, w.posts.get(body.url))
      w.posts.delete(body.url)
      return new Response('', { status: 201, headers: { location: to } })
    }
    const location = w.location ?? `https://ann.example/posts/${++w.n}`
    w.posts.set(location, body.properties)
    return new Response('', { status: w.status, headers: { location } })
  })
  return Object.assign(w, { fetchFn: fetchFn as unknown as typeof fetch })
}

async function setup() {
  const w = website(), t = await makeTestApp(), raw = t.repo.raw, net = new NetworkStore(raw)
  const site = createSite({ publicUrl: PUB, website: createWebsiteClient({ fetchFn: w.fetchFn, lookupFn, readPageLogin }), fetchFn: w.fetchFn, lookupFn })
  const item = (id: string) => t.store.snapshot((tx) => tx.projectItem(id, { localAccountId: null }))
  const worker = createNetworkWorker({
    store: net, clients: { site }, answers: createAnswers(),
    out: createOut({ raw, publicUrl: PUB, itemOf: item, copiesOf: (ids) => net.of(ids), readLink: async () => null, loadPhoto: async () => null, cards: { get: async () => 'busy' }, siteName: async () => 'RSC' }),
  })
  const other = { begin: vi.fn(), finish: vi.fn(), signOut: vi.fn(), clientMetadata: () => ({}) }
  const app = createApp({
    service: t.service, token: 'secret', auth: t.auth, users: t.repo, feeds: { publicUrl: PUB, hubUrl: null, rssCloud: false },
    sources: { service: createSourceService(t.repo, PUB), repo: t.repo.sources }, logical: { store: t.store, acquisition: createAcquisition({ db: t.db }) },
    webmentions: { store: t.webmentions, publicUrl: PUB, wake: () => {} }, networks: { store: net, on: { publicUrl: PUB, mastodon: other, bluesky: other, site, worker } as never },
  })
  const member = async (name: string) => {
    const cookie = await t.register(`${name}@x.test`), { user } = await t.me(cookie)
    t.repo.people.stampApproved(user.id, new Date().toISOString())
    return { ...(await t.repo.getUser(user.id))!, cookie, unlock: randomBytes(32).toString('base64url') }
  }
  type Who = Awaited<ReturnType<typeof member>>
  const ann = await member('ann')
  const call = async (method: string, path: string, body?: unknown, who: Pick<Who, 'cookie'> & { unlock?: string } = ann) => {
    const res = await app.request(path, { method, headers: { 'content-type': 'application/json', origin: 'http://web.test', 'x-forwarded-for': uniqueIp(), cookie: who.cookie, ...(who.unlock && { 'x-rsc-unlock': who.unlock }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    const text = await res.text()
    return { status: res.status, body: text.startsWith('{') ? JSON.parse(text) : text }
  }
  const start = async (typed = 'ann.example') => {
    const { status, body } = await call('POST', '/me/networks/site/start', { website: typed })
    if (status !== 200) return { status, body, back: null }
    const u = new URL(body.url)
    w.challenge = u.searchParams.get('code_challenge')!
    return { status, body, url: u, back: { server: u.searchParams.get('redirect_uri')!.split('/').at(-1), state: body.state, returned: body.state, code: 'CODE', iss: 'https://ann.example' } }
  }
  const connect = async () => call('POST', '/me/networks/site/finish', (await start()).back!)
  const settled = () => new Promise((r) => setTimeout(r, 40))
  let form = 0
  const publish = async (body: object, to: string[] | null = ['site']) => {
    const res = await call('POST', '/posts', { ...body, ...(to && { copies: { to, form: `f${++form}`, member: ann.id } }) })
    await settled()
    return { ...res, id: res.body.post?.id as string }
  }
  const sent = () => w.asked.filter((a) => a.url === 'POST /micropub').map((a) => a.body)
  let minute = Date.now() - 3_600_000
  const read = async (url: string, ...links: { link: string; answers?: string; html?: string }[]) => {
    if (!raw.prepare(`SELECT 1 FROM remote_sources_v2 WHERE id = ?`).get(url)) {
      raw.prepare(`INSERT INTO remote_sources_v2 (id, canonical_url, attribution_mode, operation, governance, provenance, created_at) VALUES (?, ?, 'single_publisher', 'enabled', 'allowed', 'admin_federation', ?)`).run(url, url, new Date().toISOString())
      raw.prepare(`INSERT INTO source_subscriptions_v2 (id, owner_id, source_id, state, created_at) VALUES (?, ?, ?, 'active', ?)`).run(url, ann.id, url, new Date().toISOString())
    }
    const items = links.map((e) => `<item><link>${e.link}</link><guid>${e.link}</guid><description><![CDATA[${e.html ?? 'Words'}]]></description>${e.answers ? `<source:inReplyTo>${e.answers}</source:inReplyTo>` : ''}<pubDate>${new Date(minute += 1000).toUTCString()}</pubDate></item>`)
    const xml = `<?xml version="1.0"?><rss version="2.0" xmlns:source="http://source.scripting.com/"><channel><title>x</title>${items.join('')}</channel></rss>`
    await createAcquisition({ db: t.db, lookupFn, fetchFn: (async () => new Response(xml)) as unknown as typeof fetch }).acquireSource(url, { kind: 'scheduled' }, undefined)
    drainReconciliation({ store: t.store, now: () => new Date().toISOString() })
    return links.map((e) => raw.prepare(`SELECT ik.logical_item_id FROM deliveries_v2 d JOIN logical_identity_keys_v2 ik ON ik.kind = 'delivery' AND ik.key = d.id WHERE d.source_id = ? AND d.key = ?`).pluck().get(url, e.link) as string)
  }
  const timeline = async (lens: string, who: { cookie: string; handle: string } = ann) => (await call('GET', `/timeline?limit=50${lens === 'personal' ? `&followed_by=${who.handle}` : ''}`, undefined, who)).body.timeline.map((i: any) => i.id) as string[]
  return { ...t, raw, net, w, app, worker, item, member, ann, call, start, connect, settled, publish, sent, read, timeline }
}
type S = Awaited<ReturnType<typeof setup>>
const copy = (s: S, id: string) => s.net.copiesOf(id)[0]

test('connecting: asks for the rights, checks who answers, and keeps no key in the open', async () => {
  const s = await setup()
  const { url, back } = await s.start('Ann.example')
  expect(url!.origin + url!.pathname).toBe('https://ann.example/auth')
  expect(Object.fromEntries(url!.searchParams)).toMatchObject({ response_type: 'code', client_id: `${PUB}/client-metadata.json`, scope: 'create update delete media', me: ME, code_challenge_method: 'S256' })
  // Another member, another state, another name of the server, a wrong way back.
  const bob = await s.member('bob')
  expect((await s.call('POST', '/me/networks/site/finish', back, bob)).body).toEqual({ error: 'expired' })
  expect((await s.call('POST', '/me/networks/site/finish', { ...back, returned: 'x' })).body).toEqual({ error: 'expired' })
  expect((await s.call('POST', '/me/networks/site/finish', { ...back, iss: 'https://evil.example' })).body).toEqual({ error: 'refused' })
  expect(await s.connect()).toEqual({ status: 200, body: { address: 'ann.example' } })
  expect((await s.call('GET', '/me/networks')).body).toMatchObject({ networks: [{ network: 'site', here: { address: 'ann.example' } }, { network: 'mastodon' }, { network: 'bluesky' }], acts: null, knownSite: null })
  expect(s.raw.prepare(`SELECT CAST(sealed AS TEXT) FROM network_links`).pluck().get()).not.toContain('KEY-1')
})

test('what cannot be connected, and why; an access that is not kept is given back', async () => {
  const s = await setup()
  expect((await s.start('not an address')).body).toEqual({ error: 'address' })
  expect((await s.start('other.example')).body).toEqual({ error: 'unreachable' })
  s.w.head = '<link rel="indieauth-metadata" href="/meta">'
  expect((await s.start()).body).toEqual({ error: 'no-micropub' })
  s.w.head = '<link rel="micropub" href="/micropub">'
  expect((await s.start()).body).toEqual({ error: 'no-login' })
  s.w.head = website().head
  s.w.scope = 'profile'
  expect((await s.connect()).body).toEqual({ error: 'no-create' })
  s.w.scope = undefined
  s.w.me = 'https://somebody.example/'
  expect((await s.connect()).status).toBe(400)
  expect(s.w.asked.filter((a) => a.body?.action === 'revoke')).toHaveLength(2)
  expect(s.raw.prepare(`SELECT count(*) FROM network_links`).pluck().get()).toBe(0)
})

test('each type goes there as what it is', async () => {
  const s = await setup()
  await s.connect()
  const here = (await s.publish({ content: 'Mine' }, null)).id
  const { id } = await s.publish({ content: 'Hello *there*' })
  expect(copy(s, id)).toMatchObject({ network: 'site', state: 'sent', url: 'https://ann.example/posts/1' })
  expect(s.net.of([id]).get(id)).toEqual([{ network: 'site', url: 'https://ann.example/posts/1' }])
  await s.publish({ title: 'Maps', content: 'Forty.' })
  await s.publish({ content: 'Yes', inReplyTo: here })
  await s.publish({ content: 'Yes', replyPage: { url: FAR } })
  await s.publish({ content: 'Look', act: { does: 'quote', url: FAR } })
  await s.publish({ content: 'For May', act: { does: 'bookmark', post: here } })
  expect(s.sent().map((b) => { const { published, ...p } = b.properties; expect(b.type).toEqual(['h-entry']); expect(published[0]).toMatch(/^20/); return p })).toEqual([
    { content: ['Hello *there*'] },
    { name: ['Maps'], content: ['Forty.'] },
    { content: ['Yes'], 'in-reply-to': [`${PUB}/post/${here}`] },
    { content: ['Yes'], 'in-reply-to': [FAR] },
    { content: [`Look\n\n<${FAR}>`], 'quotation-of': [FAR] },
    { content: ['For May'], 'bookmark-of': [`${PUB}/post/${here}`] },
  ])
})

test('hashtags go there as categories too, and away again', async () => {
  const s = await setup()
  await s.connect()
  const { id } = await s.publish({ content: 'Low #tide' }), { url } = copy(s, id)
  expect(s.sent()[0].properties).toMatchObject({ content: ['Low #tide'], category: ['tide'] })
  await s.call('PATCH', `/posts/${id}`, { content: 'Low' })
  await s.settled()
  expect(s.sent().at(-1)).toEqual({ action: 'update', url, replace: { content: ['Low'] }, delete: ['category'] })
  // A # that was no hashtag: a category that is there is the site's own.
  const link = await s.publish({ content: 'See https://x.example/#a' })
  await s.call('PATCH', `/posts/${link.id}`, { content: 'See it' })
  await s.settled()
  expect(s.sent().at(-1)).toEqual({ action: 'update', url: copy(s, link.id).url, replace: { content: ['See it'] } })
})

test('an event goes there as one, and its changes; a site without events says so', async () => {
  const s = await setup()
  await s.connect()
  const event = { start: '2099-01-23T10:00+01:00', end: '2099-01-23T12:30+01:00', place: 'The old steps' }
  const { id } = await s.publish({ title: 'Walk', event }), { url } = copy(s, id)
  expect(s.sent()).toMatchObject([{ type: ['h-event'], properties: { name: ['Walk'], start: [event.start], end: [event.end], location: ['The old steps'] } }])
  await s.call('PATCH', `/posts/${id}`, { title: 'Walk', content: '', event: { start: '2099-01-24' } })
  await s.settled()
  expect(s.sent().at(-1)).toEqual({ action: 'update', url, replace: { name: ['Walk'], start: ['2099-01-24'] }, delete: ['end', 'location', 'content'] })
  await s.call('POST', `/posts/${id}/cancel`)
  await s.settled()
  expect(s.sent().at(-1).replace.content).toEqual(['**This event is cancelled.**'])
  s.w.status = 501
  expect(copy(s, (await s.publish({ title: 'Walk', event })).id)).toMatchObject({ state: 'refused', why: 'Your website does not take this type of post.' })
})

test('pictures go to the media address first; a site without one gets no post without them', async () => {
  const s = await setup()
  await s.connect()
  const picture = async () => (await (await s.app.request('/me/pictures', { method: 'POST', headers: { cookie: s.ann.cookie, origin: 'http://web.test', 'content-type': 'application/octet-stream' }, body: new Uint8Array(smallPicture) })).json() as { id: string }).id
  const { id } = await s.publish({ content: '', pictures: [{ id: await picture(), alt: 'A fern' }] })
  expect(s.sent().at(-1).properties).toMatchObject({ photo: [{ value: 'https://ann.example/pictures/1.jpg', alt: 'A fern' }] })
  expect(s.w.files[0]).toMatch(/^[0-9a-f]{20}\.jpg$/) // of its own, or one would replace the other
  // Taking the picture out takes it out there as well.
  expect((await s.call('PATCH', `/posts/${id}`, { content: 'words', pictures: [] })).status).toBe(200)
  await s.settled()
  expect(s.sent().at(-1)).toEqual({ action: 'update', url: copy(s, id).url, replace: { content: ['words'] }, delete: ['photo'] })
  // Words only: the pictures are not sent again. No words: they go there as well.
  const again = await s.publish({ content: 'one', pictures: [{ id: await picture(), alt: '' }] }), files = s.w.files.length
  await s.call('PATCH', `/posts/${again.id}`, { content: 'two' })
  await s.settled()
  expect(s.sent().at(-1)).toEqual({ action: 'update', url: copy(s, again.id).url, replace: { content: ['two'] } })
  await s.call('PATCH', `/posts/${again.id}`, { content: '' })
  await s.settled()
  expect(s.sent().at(-1)).toEqual({ action: 'update', url: copy(s, again.id).url, replace: {}, delete: ['content'] })
  expect([s.w.files.length, copy(s, again.id).why]).toEqual([files, null])
  s.w.media = false
  await s.call('DELETE', '/me/networks/site')
  await s.connect()
  const no = await s.publish({ content: 'x', pictures: [{ id: await picture(), alt: '' }] })
  expect(copy(s, no.id)).toMatchObject({ state: 'refused', why: 'Your website takes no pictures from RSC.' })
})

test('a change and a removal reach the site', async () => {
  const s = await setup()
  await s.connect()
  const { id } = await s.publish({ title: 'Maps', content: 'one' }), { url } = copy(s, id)
  await s.call('PATCH', `/posts/${id}`, { title: 'Two maps', content: 'two' })
  await s.settled()
  expect(s.sent().at(-1)).toEqual({ action: 'update', url, replace: { name: ['Two maps'], content: ['two'] } })
  expect((await s.call('DELETE', `/posts/${id}`)).body).toEqual({ ok: true, left: [] })
  expect(s.sent().at(-1)).toEqual({ action: 'delete', url })
  expect(s.w.posts.size).toBe(0)
})

test('a new title gives it a new address there; neither the old nor the new one is shown twice', async () => {
  const s = await setup()
  await s.connect()
  const { id } = await s.publish({ title: 'Maps', content: 'one' }), [old] = await s.read(OWN, { link: copy(s, id).url! })
  s.w.renames = true
  await s.call('PATCH', `/posts/${id}`, { title: 'Two maps', content: 'one' })
  await s.settled()
  expect(copy(s, id)).toMatchObject({ url: 'https://ann.example/posts/2', remoteId: 'https://ann.example/posts/2' })
  const [renamed] = await s.read(OWN, { link: 'https://ann.example/posts/2' })
  const seen = await s.timeline('personal')
  expect([seen.includes(id), seen.includes(old), seen.includes(renamed)]).toEqual([true, false, false])
  await s.call('DELETE', `/posts/${id}`)
  expect(s.sent().at(-1)).toEqual({ action: 'delete', url: 'https://ann.example/posts/2' })
  expect(s.raw.prepare('SELECT count(*) FROM site_addresses').pluck().get()).toBe(0)
})

test('like, repost and bookmark: the first asks, then the answer holds; taken back, it goes there too', async () => {
  const s = await setup(), far = (await s.publish({ content: 'x' }, null)).id
  const like = async (does: string) => { const r = (await s.call('POST', '/acts', { does, post: far })).body; await s.settled(); return r as { id: string; ask: string | null } }
  expect((await like('repost')).ask).toBeNull() // not connected
  await s.connect()
  const first = await like('like')
  expect(first.ask).toBe('ann.example')
  expect(s.sent()).toEqual([])
  expect((await s.call('PUT', '/me/networks/acts', { on: true, post: first.id })).status).toBe(200)
  await s.settled()
  expect(s.sent()).toMatchObject([{ properties: { 'like-of': [`${PUB}/post/${far}`] } }])
  expect(s.sent()[0].properties).not.toHaveProperty('content')
  expect((await like('bookmark')).ask).toBeNull()
  expect(s.sent()).toHaveLength(2)
  await s.call('DELETE', `/posts/${first.id}`)
  expect(s.sent().at(-1)).toMatchObject({ action: 'delete' })
  await s.call('PUT', '/me/networks/acts', { on: false })
  await like('like')
  expect(s.sent()).toHaveLength(3)
  // The box in New is a choice as well. Somebody else's post cannot be sent.
  const bob = await s.member('bob'), his = (await s.call('POST', '/acts', { does: 'like', post: far }, bob)).body.id
  await s.call('PUT', '/me/networks/acts', { on: true, post: his })
  await s.settled()
  expect(s.sent()).toHaveLength(3)
  expect((await s.call('GET', '/me/networks')).body.acts).toBe(true)
  // After a disconnect it is asked again.
  await s.call('DELETE', '/me/networks/site')
  expect((await s.call('GET', '/me/networks')).body.acts).toBeNull()
})

test('two posts at once with a key that ended: it is renewed once, and both go out', async () => {
  const s = await setup()
  s.w.refresh = 'AGAIN'
  await s.connect()
  s.w.valid = 'nothing'
  const ids = (await Promise.all([s.publish({ content: 'a' }), s.publish({ content: 'b' })])).map((p) => p.id)
  expect(ids.map((id) => copy(s, id).state)).toEqual(['sent', 'sent'])
  expect(s.w.asked.filter((a) => a.body?.grant_type === 'refresh_token')).toHaveLength(1)
})

test('what goes wrong there: said, and never sent twice by itself', async () => {
  const s = await setup()
  await s.connect()
  for (const [set, state, why] of [
    [{ status: 403 }, 'refused', /does not allow/], [{ status: 413 }, 'refused', /refused it \(413\)/], [{ status: 429 }, 'waiting', /asks to wait/],
    [{ status: 500 }, 'unclear', /did not answer/], [{ status: 501 }, 'refused', /this type of post/], [{ status: 201, location: 'https://evil.example/x' }, 'unclear', /where the post is/], [{ status: 202, location: undefined, down: true }, 'unclear', /did not answer/],
  ] as const) {
    Object.assign(s.w, set)
    const { id } = await s.publish({ content: 'x' })
    expect(copy(s, id), JSON.stringify(set)).toMatchObject({ state, why: expect.stringMatching(why) })
  }
  Object.assign(s.w, { down: false, status: 202, valid: 'other' })
  const { id } = await s.publish({ content: 'over' })
  expect(copy(s, id)).toMatchObject({ state: 'refused', why: expect.stringContaining('Connect again') })
  expect(s.net.elsewhere(s.ann.id, '')).toEqual([])
  await s.worker.stop()
})

test('a key that ended is renewed once, if the site gave the means', async () => {
  const s = await setup()
  s.w.refresh = 'AGAIN'
  await s.connect()
  s.w.valid = 'nothing'
  const { id } = await s.publish({ content: 'x' })
  expect(copy(s, id).state).toBe('sent')
  await s.publish({ content: 'y' })
  expect(s.w.asked.filter((a) => a.url === 'POST /token' && a.body.grant_type === 'refresh_token')).toHaveLength(1)
})

// ---- nothing twice ----

const OWN = 'https://ann.example/feed.xml'

test('the entry of the site\'s feed is left out where the post here stands, and only there', async () => {
  const s = await setup()
  await s.connect()
  const { id } = await s.publish({ content: 'Mine' }), bob = await s.member('bob')
  // As a feed may spell it.
  const [entry, other] = await s.read(OWN, { link: 'http://www.ann.example/posts/1/' }, { link: 'https://ann.example/posts/other' })
  s.raw.prepare(`INSERT INTO source_subscriptions_v2 (id, owner_id, source_id, state, created_at) VALUES ('b', ?, ?, 'active', '2026')`).run(bob.id, OWN)
  for (const lens of ['personal', 'public']) expect(await s.timeline(lens), lens).toEqual(expect.arrayContaining([id, other]))
  for (const lens of ['personal', 'public']) expect(await s.timeline(lens), lens).not.toContain(entry)
  // Bob follows only the site.
  expect(await s.timeline('personal', bob)).toEqual(expect.arrayContaining([entry, other]))
  expect(s.item(entry)).toMatchObject({ id: entry, sameAs: id })
  expect(s.item(other)).not.toHaveProperty('sameAs')
  // Without the post here it is everywhere again.
  s.raw.prepare(`UPDATE users SET approved_at = NULL WHERE id = ?`).run(s.ann.id)
  expect(await s.timeline('public', bob)).toContain(entry)
  s.raw.prepare(`UPDATE users SET approved_at = '2026' WHERE id = ?`).run(s.ann.id)
  s.w.status = 500 // the site keeps it
  await s.call('DELETE', `/posts/${id}`)
  expect(await s.timeline('personal')).toContain(entry)
})

test('in a conversation the reply stands once; one that was answered there stays', async () => {
  const s = await setup()
  await s.connect()
  const root = (await s.publish({ content: 'root' }, null)).id, { id } = await s.publish({ content: 'Yes', inReplyTo: root })
  const [entry] = await s.read(OWN, { link: 'https://ann.example/posts/1', answers: `${PUB}/post/${root}` })
  const ids = async () => (await s.call('GET', `/post/${root}/thread`)).body.nodes.map((n: any) => n.item?.id ?? n.logicalItemId)
  expect(await ids()).toEqual([root, id])
  expect(s.item(root)).toMatchObject({ directReplyCount: 1, conversationReplyCount: 1 })
  await s.read('https://eve.example/feed.xml', { link: 'https://eve.example/1', answers: 'https://ann.example/posts/1' })
  expect(await ids()).toContain(entry)
})

test('a site cannot make somebody else\'s post go away by naming it as its own', async () => {
  const s = await setup()
  // One server with the sites of many.
  await s.connect()
  s.raw.prepare(`UPDATE network_links SET account_id = 'https://ann.example/~ann'`).run()
  const [bobs] = await s.read('https://ann.example/~bob/feed.xml', { link: 'https://ann.example/~bob/1' })
  s.w.location = 'https://ann.example/~bob/1'
  expect(copy(s, (await s.publish({ content: 'x' })).id)).toMatchObject({ state: 'sent' })
  expect(await s.timeline('public')).toContain(bobs)
  // Below her own address, but known before.
  const [known] = await s.read('https://ann.example/~ann/feed.xml', { link: 'https://ann.example/~ann/old' })
  s.w.location = 'https://ann.example/~ann/old'
  await s.publish({ content: 'x' })
  expect(await s.timeline('public')).toContain(known)
  s.w.location = 'https://ann.example/~ann/new'
  await s.publish({ content: 'x' })
  const [made] = await s.read('https://ann.example/~ann/feed.xml', { link: 'https://ann.example/~ann/new' })
  expect(await s.timeline('public')).not.toContain(made)
})

test('For you tells of a reply once', async () => {
  const s = await setup(), bob = await s.member('bob')
  await s.connect()
  const post = (await s.call('POST', '/posts', { content: 'by Bob' }, bob)).body.post.id
  const { id } = await s.publish({ content: 'Yes', inReplyTo: post })
  await s.read(OWN, { link: 'https://ann.example/posts/1', answers: `${PUB}/post/${post}` })
  expect((await s.call('GET', '/me/for-you', undefined, bob)).body.entries.map((e: any) => e.item.id)).toEqual([id])
  expect((await s.call('GET', '/me', undefined, bob)).body.forYouNew).toBe(1)
})

test('a like of what is gone sends nothing; words for a pressed one follow the box', async () => {
  const s = await setup(), far = (await s.publish({ content: 'x' }, null)).id
  await s.connect()
  await s.call('POST', '/acts', { does: 'like', post: far })
  expect((await s.publish({ content: 'Ferns!', act: { does: 'like', post: far } })).body.ask).toBeNull()
  expect(s.sent()).toMatchObject([{ properties: { content: ['Ferns!'], 'like-of': [`${PUB}/post/${far}`] } }])
  await s.call('PUT', '/me/networks/acts', { on: false })
  const other = (await s.publish({ content: 'y' }, null)).id, bare = (await s.call('POST', '/acts', { does: 'repost', post: other })).body.id
  await s.call('DELETE', `/posts/${other}`)
  await s.call('PUT', '/me/networks/acts', { on: true, post: bare })
  await s.settled()
  expect(s.sent()).toHaveLength(1)
})

test('two sites with one login server: the key goes only to the one it is for', async () => {
  const seen: string[] = [], fetchFn = (async (input: string, init: RequestInit = {}) => {
    const url = new URL(input), page = (micropub: string) => new Response(`<html><head><link rel="indieauth-metadata" href="https://login.example/meta"><link rel="micropub" href="${micropub}"></head></html>`, { headers: { 'content-type': 'text/html' } })
    if (new Headers(init.headers).has('authorization')) seen.push(url.host)
    if (url.href === 'https://evil.example/') return page('https://evil.example/mp')
    if (url.href === 'https://ann.example/') return page('https://ann.example/mp')
    if (url.href === 'https://ann.example/go') return new Response(null, { status: 302, headers: { location: 'https://evil.example/' } })
    if (url.pathname === '/meta') return Response.json({ issuer: 'https://login.example', authorization_endpoint: 'https://login.example/auth', token_endpoint: 'https://login.example/token' })
    if (url.pathname === '/token') return Response.json({ access_token: 'K', me })
    return Response.json({})
  }) as unknown as typeof fetch
  let me = 'https://ann.example/'
  const site = createSite({ publicUrl: PUB, website: createWebsiteClient({ fetchFn, lookupFn, readPageLogin }), fetchFn, lookupFn })
  const { account, keys } = await site.finish(await site.begin('evil.example', () => `${PUB}/x`), 'C', 'https://login.example')
  expect([account.accountId, keys.micropub, seen]).toEqual(['https://ann.example/', 'https://ann.example/mp', ['ann.example']])
  // An address of hers that only leads to the other site is not hers.
  me = 'https://ann.example/go'
  await expect(site.begin('ann.example/go', () => `${PUB}/x`).then((p) => site.finish(p, 'C', 'https://login.example'))).rejects.toMatchObject({ code: 'refused' })
})

test('one like, here, by feed and by webmention', async () => {
  const s = await setup()
  await s.connect()
  const post = (await s.publish({ content: 'x' }, null)).id
  s.net.setActsToSite(s.ann.id, true)
  await s.call('POST', '/acts', { does: 'like', post })
  await s.settled()
  const likes = async () => (await s.call('POST', '/numbers', { posts: [post] })).body.numbers[post].likes
  await s.read(OWN, { link: 'https://ann.example/posts/1', html: `<a class="u-like-of" href="${PUB}/post/${post}">x</a>` })
  s.webmentions.apply({ postId: post, source: 'https://ann.example/posts/1', read: { kind: 'like', page: 'https://ann.example/posts/1', site: 'ann.example', authorName: 'Ann', authorUrl: ME, content: '', publishedAt: new Date().toISOString() }, now: new Date().toISOString() })
  s.raw.prepare(`UPDATE webmentions SET state = 'shown'`).run()
  expect(await likes()).toBe(1)
  expect(s.webmentions.countWaiting(s.ann.id)).toBe(0)
  expect(JSON.stringify((await s.call('GET', `/post/${post}/thread`)).body)).not.toContain('ann.example/posts/1"')
})

test('the site tells the others; RSC does only if the site has refused', async () => {
  const s = await setup(), told: string[] = []
  const wm = createWebmentionWorker({ store: s.webmentions, publicUrl: PUB, fetchPage: async () => ({ kind: 'unreachable', why: 'x' }), readPageResponse: async () => null, notify: async (source, _t, may) => { if (!may(FAR, FAR)) return 'stopped'; told.push(source); return 'sent' }, now: () => new Date(Date.now() + 120_000) })
  await s.connect()
  const run = async () => { for (let i = 0; i < 4; i++) await wm.runDue() }
  const { id } = await s.publish({ content: 'Yes', replyPage: { url: FAR } })
  await run()
  expect(told).toEqual([])
  s.w.status = 403
  const no = await s.publish({ content: 'No', replyPage: { url: FAR } })
  await run()
  expect(told).toEqual([`${PUB}/post/${no.id}`])
  // While it is on its way nobody is told.
  s.raw.prepare(`UPDATE post_copies SET state = 'waiting' WHERE post_id = ?`).run(id)
  await s.call('PATCH', `/posts/${id}`, { content: 'Yes!' })
  await run()
  expect(told).toHaveLength(1)
  await wm.stop()
})

test('an RSVP is told from here too, unless the page on the own website says it', async () => {
  const s = await setup(), told: string[] = [], clock = { at: Date.now() + 120_000 }, pages: string[] = []
  // As Indiekit's own page of an RSVP was seen on 2027-01-01: the event, and no answer.
  const page = (answer = '') => `<article class="h-entry">${answer && `<data class="p-rsvp" value="${answer}">x</data>`}<div class="u-in-reply-to h-cite"><a class="u-url" href="${FAR}">The event</a></div><span class="p-author h-card"><a class="p-name u-url" href="https://ann.example/">Ann</a></span></article>`
  let there: PageAnswer = { kind: 'gone' }
  const wm = createWebmentionWorker({
    store: s.webmentions, publicUrl: PUB, readPageResponse, fetchPage: async (url) => { pages.push(url); return there.kind === 'page' ? { ...there, url } : there },
    notify: async (source, _t, may) => { if (!may(FAR, FAR)) return 'stopped'; told.push(source); return 'sent' }, now: () => new Date(clock.at),
  })
  const run = async (later = 0) => { clock.at += later; for (let i = 0; i < 4; i++) await wm.runDue() }
  await s.connect()
  s.net.setActsToSite(s.ann.id, true)
  const QUARTER = 15 * 60_000 + 1000
  const going = async (answer: string, url = FAR) => { const { body } = await s.call('POST', '/acts', { does: 'rsvp', answer, url }); await s.settled(); return body.post?.id ?? body.id }

  // Not built yet: it waits. Then the page is there and says it: RSC stays silent.
  await going('yes')
  await run()
  expect([told, pages.length]).toEqual([[], 1])
  there = { kind: 'page', html: page('yes'), url: '' }
  await run(QUARTER)
  await run(QUARTER * 100)
  expect([told, pages.length]).toEqual([[], 2])
  // Changed, and the page still says the old one for a while.
  const id = await going('no')
  await run()
  expect(told).toEqual([])
  there = { kind: 'page', html: page(), url: '' }
  await run(QUARTER)
  expect(told).toEqual([`${PUB}/post/${id}`])
  // Told once, it is told of changes from here, whatever the page says.
  there = { kind: 'page', html: page('maybe'), url: '' }
  const asked = pages.length
  await going('maybe')
  await run()
  expect([told.length, pages.length]).toEqual([2, asked])
  await wm.stop()
})

test('an RSVP is told from here if the page on the own website never comes', async () => {
  const s = await setup(), told: string[] = [], clock = { at: Date.now() + 120_000 }
  const wm = createWebmentionWorker({ store: s.webmentions, publicUrl: PUB, readPageResponse, fetchPage: async () => ({ kind: 'gone' }), notify: async (source, _t, may) => { if (!may(FAR, FAR)) return 'stopped'; told.push(source); return 'sent' }, now: () => new Date(clock.at) })
  await s.connect()
  s.net.setActsToSite(s.ann.id, true)
  for (const body of [{ does: 'rsvp', answer: 'yes', url: FAR }, { does: 'like', url: FAR }]) await s.call('POST', '/acts', body)
  await s.settled()
  for (const [later, count] of [[0, 0], [16, 0], [61, 1], [3000, 1]]) { clock.at += later * 60_000; for (let i = 0; i < 4; i++) await wm.runDue(); expect(told.length, `${later}`).toBe(count) }
  await wm.stop()
})

test('migration 48 keeps connections, copies and what is read of them, also when it runs again', () => {
  const raw = new Database(':memory:')
  raw.pragma('foreign_keys = ON')
  for (const f of ['link_key', 'sort_at', 'part_of_page', 'same_host', 'act_words', 'about_key', 'tags_of', 'bridged']) raw.function(f, { varargs: true }, () => null)
  for (const [i, m] of MIGRATIONS.entries()) {
    if (i === 47) {
      raw.exec(`INSERT INTO users (id, kind, handle, display_name, created_at) VALUES ('u', 'local', 'u', 'u', '2026');
        INSERT INTO network_links VALUES ('u', 'mastodon', 'b', '1', 'a', 's', 500, 1, x'0102');
        INSERT INTO post_copies (post_id, network, member_id, form, account_id, server, state, url, sent_at) VALUES ('p2', 'mastodon', 'u', 'f2', '1', 's', 'sent', 'https://m.example/2', '2026-01-02'), ('p1', 'bluesky', 'u', 'f1', '1', 's', 'unclear', NULL, NULL);
        INSERT INTO network_reads VALUES ('p2', 'mastodon', 3, 1, '2026-01-03')`)
    }
    raw.transaction(() => { for (const sql of m) raw.exec(sql) })()
  }
  const all = () => ['network_links', 'post_copies', 'network_reads'].map((t) => raw.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all())
  const first = all()
  expect(first.map((t) => t.length)).toEqual([1, 2, 1])
  expect(first[1]).toMatchObject([{ post_id: 'p2', url: 'https://m.example/2' }, { post_id: 'p1' }])
  raw.transaction(() => { for (const sql of MIGRATIONS[47]) raw.exec(sql) })()
  expect(all()).toEqual(first)
  expect(raw.pragma('foreign_key_check')).toEqual([])
  raw.prepare(`DELETE FROM post_copies WHERE post_id = 'p2'`).run()
  expect(raw.prepare('SELECT count(*) FROM network_reads').pluck().get()).toBe(0)
  raw.prepare(`INSERT INTO post_copies (post_id, network, member_id, form, account_id, server, state) VALUES ('p3', 'site', 'u', 'f3', '1', 's', 'waiting')`).run()
})
