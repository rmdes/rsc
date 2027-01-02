import { expect, test } from 'vitest'
import { addressOf, copyOf, filesIn, isShare, isSilent, offlineAt, opensPage, savable, titleIn, withMark } from './rules.ts'

const at = (p: string) => new URL(p, 'https://rsc.test')

test('only what somebody reads', () => {
	for (const p of ['/', '/?tab=local&before=x', '/for-you', '/post/a-b', '/u/ann', '/u/ann/following', '/u/ann/feeds', '/u/ann/channels', '/p/x1', '/tag/rss', '/about']) expect(savable(at(p)), p).toBe(true)
	for (const p of ['/settings', '/settings/website', '/admin', '/login', '/register', '/apps/allow', '/new', '/share?url=x', '/share/done', '/quote?post=1', '/post/a/edit', '/post/a/history', '/post/a/event.ics', '/u/ann/feed.xml', '/u/ann/opml/k.opml', '/u/ann/following.opml', '/api/auth/x', '/accounts', '/offline', '/post/']) expect(savable(at(p)), p).toBe(false)
})
test('only whole pages, no frame in the post of a stranger', () => {
	const opens = (mode: RequestMode, destination: RequestDestination, p = '/post/a') => opensPage({ mode, destination }, at(p))
	expect(opens('navigate', 'document')).toBe(true)
	expect([opens('navigate', 'iframe'), opens('navigate', 'frame'), opens('navigate', 'embed'), opens('navigate', 'object'), opens('cors', ''), opens('no-cors', 'document')]).toEqual(Array(6).fill(false))
	expect(opens('navigate', 'document', '/api/auth/verify-email?token=x')).toBe(false)
})
test('a share is a whole page that is posted to /share here', () => {
	const is = (over: object = {}, p = '/share') => isShare({ method: 'POST', mode: 'navigate', destination: 'document', ...over }, new URL(p, 'https://rsc.test'), 'https://rsc.test')
	expect(is()).toBe(true)
	expect([is({ method: 'GET' }), is({ destination: 'iframe' }), is({ mode: 'cors', destination: '' }), is({}, '/share/done'), is({}, 'https://other.test/share')]).toEqual(Array(5).fill(false))
})
test('marks of one visit are no other page', () => expect(addressOf(at('/?held=1&tab=local&replied=1&missed=site#x'))).toBe('/?tab=local'))
test('the files of a page, only from the tags of its head', () => {
	expect(filesIn('<head><link href="./_app/immutable/assets/0.a-b.css" rel="stylesheet"><link rel="modulepreload" href="../_app/immutable/chunks/C9_x.js"><script src="/_app/immutable/entry/start.1.js"></script><link href="./_app/immutable/chunks/C9_x.js"></head>'))
		.toEqual(['/_app/immutable/assets/0.a-b.css', '/_app/immutable/chunks/C9_x.js', '/_app/immutable/entry/start.1.js'])
})
test('words and pictures of a stranger name no files', () => {
	const f = '/_app/immutable/chunks/x.js'
	expect(filesIn(`<head><meta name="description" content="see ${f} &lt;link href=&quot;${f}"><title>${f}</title></head><p>${f} import("${f}")</p><img alt='<link href="${f}">' src="${f}"><link href="${f}"><script>{text:"<link href=\\"${f}\\">"}</script>`)).toEqual([])
	expect(filesIn('<link href="/_app/immutable/../../u/ann/feed.xml">')).toEqual([])
	expect(filesIn(Array.from({ length: 300 }, (_, n) => `<link href="/_app/immutable/${n}.js">`).join('')).length).toBe(200)
})
test('only what may be kept is copied', async () => {
	const res = (status: number, who?: string) => new Response('words', { status, headers: who ? { 'x-rsc-page': who } : {} })
	const words = async (p: string, r: Response) => (await copyOf(at(p), r)?.text()) ?? null
	expect(await Promise.all([words('/post/a', res(200, 'u1')), words('/settings', res(200, 'u1')), words('/post/a', res(410, 'u1')), words('/post/a', res(404)), words('/post/a', res(500, 'u1')), words('/post/a', res(200))])).toEqual(['words', '', '', null, null, null])
	expect(copyOf(at('/post/a'), res(410, 'u1'))?.status).toBe(410)
})
test('no answer', () => {
	expect([502, 503, 504].map((status) => isSilent(new Response('', { status })))).toEqual([true, true, true])
	expect(isSilent(new Response('', { headers: { 'x-rsc-page': 'down' } }))).toBe(true)
	expect([200, 404, 410, 500].map((status) => isSilent(new Response('', { status })))).toEqual([false, false, false, false])
})
test('the time goes into the html tag, and nothing else changes', () =>
	expect(withMark('<!doctype html>\n<html lang="en" data-palette="rsc"><p><html ', '2027-01-01T13:20:00.000Z', 'offline')).toBe('<!doctype html>\n<html data-saved="2027-01-01T13:20:00.000Z" data-why="offline" lang="en" data-palette="rsc"><p><html '))
test('the title as it is read', () => expect([titleIn('<title>\n Q&amp;A &lt;b> · RSC</title><title>x</title>'), titleIn('<p>')]).toEqual(['Q&A <b> · RSC', '']))
test('the offline page takes along what was to be shared or written', () => {
	const to = (p: string) => { const u = at(offlineAt(at(p))); return [u.pathname, Object.fromEntries(u.searchParams)] }
	expect(to('/post/a?x=1&y=2')).toEqual(['/offline', { from: '/post/a?x=1&y=2' }])
	expect(to('/share?title=Ice&text=See+https%3A%2F%2Fa.example%2F%3Fb%3D1%26c%3D2&url=')).toEqual(['/offline', { type: 'bookmark', to: 'https://a.example/?b=1&c=2' }])
	expect(to('/share?text=Tea+%26+ice')).toEqual(['/offline', { type: 'note', text: 'Tea & ice' }])
	expect([to('/share'), to('/new')]).toEqual(Array(2).fill(['/offline', { type: 'note' }]))
	expect(to('/new?type=reply&to=https://a.example/&shared=1&cut=1')).toEqual(['/offline', { type: 'reply', to: 'https://a.example/' }])
	expect(to('/new?type=note&text=Tea&from=/x')).toEqual(['/offline', { type: 'note', text: 'Tea' }])
	const id = '0b9d5c1e-7f0a-4c55-9a53-1f6f6f1f2a10', photos = ['/offline', { type: 'photo', draft: id }]
	expect([to(`/share?draft=${id}`), to(`/new?type=photo&shared=1&draft=${id}`)]).toEqual([photos, photos])
	expect(to('/share?draft=x')).toEqual(['/offline', { type: 'note' }])
	expect(to('/new?shared=1&lost=1&text=Lake&cut=1')).toEqual(['/offline', { type: 'note', text: 'Lake', lost: '1', cut: '1' }])
})
